/**
 * Тесты bot-commands.mjs: ответ каждой команды, лимит 4096, тон без обещаний автозвонка,
 * юрдисклеймер в /start и /terms, регистрация через Bot API на моке fetch, секрет в выводе.
 * Запуск: node --test server/tests/bot-commands.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  APP_URL,
  BOT_COMMANDS,
  DOMAIN,
  TEXT_LIMIT,
  createBotApi,
  menuButton,
  messageFor,
  registerBot,
} from '../bot-commands.mjs';

const COMMANDS = ['start', 'terms', 'settings', 'support', 'paysupport', 'stop'];
const DISCLAIMER = 'инструмент самонаблюдения, не поощрение употребления';
// Формулировки из ui-terms.md («Автодействие в SOS»): приложение никогда не обещает,
// что звонит/пишет/сообщает само.
const FORBIDDEN = [
  /авто ?звонок/i,
  /auto.?call/i,
  /мы позвоним/i,
  /сами позвоним/i,
  /позвонит само/i,
  /напишет само(?!.? не)/i,
  /автоматически сообщим/i,
  /помощь вызвана/i,
];

test('каждая команда отвечает текстом ≤4096', () => {
  for (const command of COMMANDS) {
    const reply = messageFor(command);
    assert.ok(reply, `/${command} без ответа`);
    assert.equal(typeof reply.text, 'string');
    assert.ok(reply.text.length > 0, `/${command} пустой текст`);
    assert.ok(reply.text.length <= TEXT_LIMIT, `/${command}: ${reply.text.length} > ${TEXT_LIMIT}`);
  }
  assert.equal(messageFor('nope'), null);
});

test('/start и /terms несут юрдисклеймер и «звони 112 сам»', () => {
  for (const command of ['start', 'terms']) {
    const { text } = messageFor(command);
    assert.match(text, new RegExp(DISCLAIMER), `/${command} без дисклеймера`);
    assert.match(text, /звони 112 сам/, `/${command} без «звони сам»`);
    assert.match(text, /не везде в мире/, `/${command} без приписки о стране`);
  }
});

test('ни один текст не обещает автозвонок и автодействие', () => {
  for (const command of COMMANDS) {
    const { text } = messageFor(command);
    for (const pattern of FORBIDDEN) {
      assert.doesNotMatch(text, pattern, `/${command} содержит обещание автодействия: ${pattern}`);
    }
  }
});

test('список setMyCommands и menu button', () => {
  assert.deepEqual(BOT_COMMANDS.map((c) => c.command), COMMANDS);
  for (const { command, description } of BOT_COMMANDS) {
    assert.match(command, /^[a-z]+$/);
    assert.ok(description.length > 0 && description.length <= 256, command);
  }
  assert.equal(APP_URL, 'https://usnee.space/app/');
  assert.deepEqual(menuButton(), {
    type: 'web_app',
    text: 'Открыть дневник',
    web_app: { url: APP_URL },
  });
  assert.equal(messageFor('start').buttons[0][0].web_app.url, APP_URL);
  assert.equal(messageFor('settings').buttons[0][0].web_app.url, APP_URL);
});

test('документы остаются в корне сайта, не под /app/', () => {
  const { text } = messageFor('terms', { appUrl: 'https://example.test/app/' });
  assert.ok(text.includes('https://example.test/terms/'));
  assert.ok(text.includes('https://example.test/privacy/'));
  assert.ok(!text.includes('https://example.test/app/'));
});

test('registerBot на моке fetch: команды, menu button, дефолтная команда', async () => {
  const calls = [];
  const api = createBotApi('123:FAKE', async (url, init) => {
    calls.push({ method: url.split('/').pop(), body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ ok: true, result: true }) };
  });
  const result = await registerBot(api);
  assert.deepEqual(calls.map((c) => c.method), ['setMyCommands', 'setChatMenuButton', 'setMyDefaultCommand']);
  assert.deepEqual(calls[0].body.commands, BOT_COMMANDS);
  assert.equal(calls[0].body.scope.type, 'all_private_chats');
  assert.equal(calls[1].body.menu_button.type, 'web_app');
  assert.equal(calls[1].body.menu_button.web_app.url, APP_URL);
  assert.equal(calls[2].body.command, 'start');
  assert.ok(result.manual.some((line) => line.includes(`/setdomain ${DOMAIN}`)), '/setdomain не в инструкциях');
});

test('токен: без env — отказ; в сообщениях об ошибках не светится', async () => {
  assert.throws(() => createBotApi(''), /TELEGRAM_BOT_TOKEN/);
  assert.throws(() => createBotApi(undefined), /TELEGRAM_BOT_TOKEN/);

  const secret = '8200782943:SECRET_DO_NOT_PRINT';
  const failing = createBotApi(secret, async () => ({
    ok: false,
    status: 401,
    json: async () => ({ ok: false, error_code: 401, description: `bad token ${secret}` }),
  }));
  await assert.rejects(failing.call('getMe'), (error) => {
    assert.ok(!error.message.includes(secret), 'токен в тексте ошибки');
    return true;
  });

  const network = createBotApi(secret, async () => {
    throw new Error(`connect failed to api.telegram.org/bot${secret}`);
  });
  await assert.rejects(network.call('getMe'), (error) => {
    assert.ok(!error.message.includes(secret), 'токен в сетевой ошибке');
    return true;
  });
});
