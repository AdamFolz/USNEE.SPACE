-- Only the Edge Function supplies the authenticated owner. No client role can call this RPC.
create or replace function public.apply_sync_operation(p_owner bigint, p_op jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public
as $$
declare
  op_id text := p_op->>'operationId';
  eid text := p_op->>'entityId';
  typ text := p_op->>'entityType';
  action text := p_op->>'kind';
  base integer := (p_op->>'baseRevision')::integer;
  body jsonb := p_op->'payload';
  prior public.sync_operations%rowtype;
  owner_id bigint;
  rev integer;
  removed boolean;
  old_body jsonb;
  tomb boolean := action in ('delete','reverse');
  result_rev integer;
begin
  if p_owner is null or p_owner <= 0 or coalesce(op_id,'') = '' or coalesce(eid,'') = ''
     or typ is null or typ not in ('entry','batch','batch-movement','profile')
     or action is null or action not in ('create','update','delete','reverse')
     or base is null or base < 0 or base >= 2147483647 or jsonb_typeof(body) is distinct from 'object' then
    return '{"status":"rejected","errorCode":"MALFORMED_OPERATION"}';
  end if;
  -- Separate lock namespaces, always in the same order. Also covers rows not yet created.
  perform pg_advisory_xact_lock(1101, hashtext(op_id));
  select * into prior from public.sync_operations where operation_id = op_id;
  if found then
    if prior.user_id <> p_owner then return '{"status":"rejected","errorCode":"OWNERSHIP"}'; end if;
    if (prior.entity_id,prior.entity_type,prior.kind,prior.base_revision,prior.payload)
       is distinct from (eid,typ,action,base,body) then
      return '{"status":"rejected","errorCode":"MALFORMED_OPERATION"}';
    end if;
    if prior.status = 'conflict' then
      return jsonb_strip_nulls(jsonb_build_object('status','conflict','errorCode','STALE_REVISION','revision',prior.revision_out));
    end if;
    if prior.status = 'rejected' then return '{"status":"rejected","errorCode":"REJECTED"}'; end if;
    return jsonb_build_object('status','duplicate','revision',coalesce(prior.revision_out,0));
  end if;

  perform pg_advisory_xact_lock(1102, hashtext(typ || ':' || case when typ='profile' then p_owner::text else eid end));
  case typ
    when 'entry' then select user_id,revision,deleted,payload into owner_id,rev,removed,old_body
      from public.entries where entry_id = eid for update;
    when 'batch' then select user_id,revision,deleted into owner_id,rev,removed
      from public.batches where batch_id = eid for update;
    when 'batch-movement' then select user_id,revision into owner_id,rev
      from public.batch_movements where movement_id = eid for update;
    when 'profile' then select user_id,revision into owner_id,rev
      from public.profiles where user_id = p_owner for update;
  end case;
  if owner_id <> p_owner then return '{"status":"rejected","errorCode":"OWNERSHIP"}'; end if;
  if rev is not null and action='create' then
    return jsonb_build_object('status','conflict','errorCode','ALREADY_EXISTS','revision',rev);
  end if;
  if rev is null and action='update' then return '{"status":"rejected","errorCode":"NOT_FOUND"}'; end if;
  if rev is not null and rev <> base then
    insert into public.sync_operations(operation_id,user_id,entity_id,entity_type,kind,base_revision,payload,client_created_at,status,revision_out)
      values(op_id,p_owner,eid,typ,action,base,body,coalesce((p_op->>'createdAt')::timestamptz,now()),'conflict',rev);
    return jsonb_build_object('status','conflict','errorCode','STALE_REVISION','revision',rev);
  end if;
  if removed then return jsonb_build_object('status','conflict','errorCode','DELETED','revision',rev); end if;
  result_rev := coalesce(rev,base)+1;
  -- The movement FK requires the ledger first. Any subsequent exception rolls back both writes.
  insert into public.sync_operations(operation_id,user_id,entity_id,entity_type,kind,base_revision,payload,client_created_at,status,revision_out)
    values(op_id,p_owner,eid,typ,action,base,body,coalesce((p_op->>'createdAt')::timestamptz,now()),'accepted',result_rev);

  if typ='entry' and action='update' then
    if not (body ? 'notes') then old_body := old_body - 'notes'; end if;
    if jsonb_typeof(body->'timestamp')='string' then
      body := body || jsonb_build_object('occurredAt',body->'timestamp');
    end if;
    body := (old_body || body) - 'timestamp';
  end if;
  case typ
    when 'entry' then
      if rev is null then
        insert into public.entries(entry_id,user_id,revision,payload,deleted) values(eid,p_owner,result_rev,body,tomb);
      else
        update public.entries set revision=result_rev, updated_at=now(), deleted=tomb,
          payload=case when tomb then payload else body end where entry_id=eid and user_id=p_owner;
      end if;
    when 'batch' then
      if rev is null then
        insert into public.batches(batch_id,user_id,revision,payload,deleted) values(eid,p_owner,result_rev,body,tomb);
      else
        update public.batches set revision=result_rev, updated_at=now(), deleted=tomb,
          payload=case when tomb then payload else body end where batch_id=eid and user_id=p_owner;
      end if;
    when 'batch-movement' then
      if rev is null then
        insert into public.batch_movements(movement_id,user_id,revision,operation_id,batch_id,entry_id,kind,delta_mass_mg,delta_volume_ml)
          values(eid,p_owner,result_rev,op_id,body->>'batchId',body->>'entryId',body->>'kind',
                 (body->>'deltaMassMg')::numeric,(body->>'deltaVolumeMl')::numeric);
      else
        update public.batch_movements set revision=result_rev where movement_id=eid and user_id=p_owner;
      end if;
    when 'profile' then
      if rev is null then
        insert into public.profiles(user_id,revision,payload) values(p_owner,result_rev,body);
      else
        update public.profiles set revision=result_rev, updated_at=now(), payload=body where user_id=p_owner;
      end if;
  end case;
  return jsonb_build_object('status','accepted','revision',result_rev);
end;
$$;
revoke all on function public.apply_sync_operation(bigint,jsonb) from public, anon, authenticated;
grant execute on function public.apply_sync_operation(bigint,jsonb) to service_role;
