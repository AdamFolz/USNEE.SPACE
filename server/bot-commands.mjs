/**
 * Бот @usnee_bot: тексты команд, список для setMyCommands, menu button, скрипт регистрации.
 *
 * Токен — только из окружения (TELEGRAM_BOT_TOKEN), в вывод не печатается.
 * Тон — docs/ui-terms.md: «ты», факт без оценок и морали, никаких обещаний автодействий.
 * Юрдисклеймер «инструмент самонаблюдения, не поощрение употребления» — в /start и /terms
 * (PRODUCT.md:59, ui-terms.md «Находки» №8). Номер 112 — единый источник (DECISIONS.md 03.12.2026),
 * приписка о стране обязательна.
 */

export const APP_URL = 'https://usnee.space/app/';
/** Значение для BotFather /setdomain — отдельного метода Bot API нет, только ручное действие. */
export const DOMAIN = 'usnee.space';
export const TEXT_LIMIT = 4096;

/** Список для setMyCommands. */
export const BOT_COMMANDS = [
  { command: 'start', description: 'открыть дневник' },
  { command: 'terms', description: 'условия' },
  { command: 'settings', description: 'настройки' },
  { command: 'support', description: 'поддержка' },
  { command: 'paysupport', description: 'платежи и возвраты' },
  { command: 'stop', description: 'отписаться' },
];

const DISCLAIMER =
  'USNEE — инструмент самонаблюдения, не поощрение употребления. Приложение не медицинское: ' +
  'не ставит диагнозов, не оказывает помощь и не звонит само. При угрозе жизни звони 112 сам. ' +
  'Номер по умолчанию 112 действует во всех странах ЕС, но не везде в мире — убедись, что он ' +
  'работает в твоей стране.';

/** Menu button: «Открыть дневник» → web_app с URL приложения. */
export function menuButton(appUrl = APP_URL) {
  return { type: 'web_app', text: 'Открыть дневник', web_app: { url: appUrl } };
}

/**
 * Ответ на команду: { text, buttons? }; buttons — inline-клавиатура с web_app.
 * Неизвестная команда → null.
 */
export function messageFor(command, options = {}) {
  const appUrl = options.appUrl ?? APP_URL;
  const openButton = [[menuButton(appUrl)]];
  const withButton = (text) => ({ text, buttons: openButton });

  switch (command) {
    case 'start':
      return withButton(
        'Дневник самонаблюдения. Аккаунт не нужен, записи лежат на устройстве — уходят только ' +
          'если сам включишь синхронизацию.\n\n' + DISCLAIMER + '\n\n' +
          'Команды: /terms — условия, /settings — настройки, /support — поддержка, ' +
          '/paysupport — платежи и возвраты, /stop — рассылка.',
      );
    case 'terms':
      return {
        text:
          'Условия использования.\n\n' +
          '1. Данные на устройстве. Синхронизация — только по твоему согласию, сервер в ЕС ' +
          '(Frankfurt).\n' +
          '2. PIN — шторка на экране, а не шифрование базы.\n' +
          '3. Всё в приложении запускаешь ты сам: оно не звонит и не пишет никуда без твоего ' +
          'нажатия.\n' +
          '4. Платежи внутри Telegram — только Telegram Stars; возврат оформляет Telegram.\n' +
          '5. Возраст — 18+.\n\n' + DISCLAIMER + '\n\n' +
          `Полный текст: ${new URL('/terms/', appUrl).href} · политика: ${new URL('/privacy/', appUrl).href}`,
      };
    case 'settings':
      return withButton(
        'Настройки живут в приложении: тема, PIN, напоминания, синхронизация, удаление данных. ' +
          'Через бота они не меняются.',
      );
    case 'support':
      return {
        text:
          'Поддержка. Напиши сюда, в этот чат, — сообщение дойдёт до владельца приложения. ' +
          'Ответ не мгновенный.\n\nЗаписи бот не видит: они на устройстве или в твоей ' +
          'синхронизации, доступ к ним только у тебя.',
      };
    case 'paysupport':
      return {
        text:
          'Платежи и возвраты. Продажи внутри Telegram идут через Telegram Stars — это ' +
          'собственность Telegram, не приложения.\n\nЕсли нужно разобраться с покупкой, напиши ' +
          'сюда дату и сумму: владелец проверит выдачу и при необходимости оформит возврат через ' +
          'Bot API. Спорные платежи — тоже сюда.',
      };
    case 'stop':
      return {
        text:
          'Рассылок от бота нет: он не пишет первым и не шлёт напоминания. Напоминания живут ' +
          'только в приложении и отключаются в Настройках.\n\nУдалить все данные — Настройки в ' +
          'приложении: «Удалить все данные» → «Точно?» → «Это навсегда.»',
      };
    default:
      return null;
  }
}

/** Обёртка Bot API: токен живёт в замыкании, в сообщениях об ошибках не появляется. */
export function createBotApi(token, fetchImpl = fetch) {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN не задан');
  const secret = String(token);
  const scrub = (s) => String(s).split(secret).join('[токен]');
  return {
    async call(method, params = {}) {
      const response = await fetchImpl(`https://api.telegram.org/bot${secret}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      }).catch((error) => {
        throw new Error(scrub(error?.message ?? error));
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.ok !== true) {
        throw new Error(scrub(`${method}: ${body?.description ?? response.status}`));
      }
      return body.result;
    },
  };
}

/**
 * Регистрация: команды, menu button, дефолтная команда. /setdomain через Bot API
 * недоступен — возвращается список ручных действий в BotFather.
 */
export async function registerBot(api, options = {}) {
  const appUrl = options.appUrl ?? APP_URL;
  await api.call('setMyCommands', { commands: BOT_COMMANDS, scope: { type: 'all_private_chats' } });
  await api.call('setChatMenuButton', { menu_button: menuButton(appUrl) });
  await api.call('setMyDefaultCommand', { command: 'start', description: 'открыть дневник' });
  return { appUrl, manual: [`BotFather: /setdomain ${DOMAIN} (через web_app URL ${appUrl})`] };
}

/** Точка входа: node server/bot-commands.mjs — токен из env, в вывод не попадает. */
if (process.argv[1] && process.argv[1].endsWith('bot-commands.mjs')) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.log('Нужен TELEGRAM_BOT_TOKEN в окружении. Токен в репо и в вывод не класть.');
    process.exitCode = 1;
  } else {
    try {
      const result = await registerBot(createBotApi(token), { appUrl: process.env.USNEE_MINI_APP_URL ?? APP_URL });
      console.log(`Готово: команды и menu button для ${result.appUrl}`);
      for (const line of result.manual) console.log(line);
    } catch (error) {
      console.log(`Ошибка Bot API: ${String(error.message).replaceAll(token, '[токен]')}`);
      process.exitCode = 1;
    }
  }
}
