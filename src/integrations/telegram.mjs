// Telegram approval bot. Only messages from the configured chat id are ever acted on.
import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../ai/errors.mjs';

const MAX_UPLOAD = 49 * 1024 * 1024; // Bot API limit is 50 MB

export class Telegram {
  constructor({ token, chatId, fetchImpl = fetch, dryRun = false, logger }) {
    Object.assign(this, { token, chatId: chatId ? String(chatId) : '', fetchImpl, dryRun, logger });
    this.outbox = []; // what dry-run would have sent
  }
  get configured() { return Boolean(this.token && this.chatId); }

  async #call(method, payload, { timeoutMs = 60000 } = {}) {
    if (!this.token) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
    const isForm = payload instanceof FormData;
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST', signal: ctrl.signal,
        headers: isForm ? undefined : { 'content-type': 'application/json' },
        body: isForm ? payload : JSON.stringify(payload ?? {}),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) throw new Error(`Telegram ${method} failed: HTTP ${res.status} ${j.description ?? ''}`);
      return j.result;
    } catch (e) {
      throw new Error(redact(e.name === 'AbortError' ? `Telegram ${method} timed out` : e.message, [this.token]));
    } finally { clearTimeout(t); }
  }

  #guardDry(kind, data) {
    if (!this.dryRun) return false;
    this.outbox.push({ kind, ...data });
    this.logger?.info?.(`[dry-run] would send Telegram ${kind}${data.caption || data.text ? `: ${String(data.caption || data.text).slice(0, 80)}…` : ''}`);
    return true;
  }

  async sendMessage(text, replyMarkup) {
    if (this.#guardDry('message', { text })) return { message_id: 0 };
    return this.#call('sendMessage', { chat_id: this.chatId, text: text.slice(0, 4000), reply_markup: replyMarkup });
  }

  async #sendFile(method, field, file, caption, replyMarkup, extra = {}) {
    if (this.#guardDry(field, { file, caption })) return { message_id: 0 };
    const size = fs.statSync(file).size;
    if (size > MAX_UPLOAD) throw new Error(`${path.basename(file)} is ${(size / 1048576).toFixed(0)} MB; Telegram bots can send at most 50 MB.`);
    const form = new FormData();
    form.set('chat_id', this.chatId);
    if (caption) form.set('caption', caption.slice(0, 1000));
    if (replyMarkup) form.set('reply_markup', JSON.stringify(replyMarkup));
    for (const [k, v] of Object.entries(extra)) form.set(k, String(v));
    form.set(field, new Blob([fs.readFileSync(file)]), path.basename(file));
    return this.#call(method, form, { timeoutMs: 180000 });
  }
  sendVideo(file, caption, replyMarkup) { return this.#sendFile('sendVideo', 'video', file, caption, replyMarkup, { supports_streaming: true }); }
  sendPhoto(file, caption) { return this.#sendFile('sendPhoto', 'photo', file, caption); }

  answerCallback(id, text) { return this.dryRun ? null : this.#call('answerCallbackQuery', { callback_query_id: id, text }); }

  /** Returns updates already filtered to the configured chat. */
  async poll(offset) {
    const updates = await this.#call('getUpdates', { offset, timeout: 0, allowed_updates: ['message', 'callback_query'] });
    const mine = [];
    for (const u of updates) {
      const chat = String(u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? '');
      if (chat === this.chatId) mine.push(u);
      else this.logger?.warn?.(`Ignoring Telegram update from unauthorised chat ${chat || '(unknown)'}.`);
    }
    return { updates: mine, nextOffset: updates.length ? updates[updates.length - 1].update_id + 1 : offset };
  }

  /** For `telegram-id`: find the chat id of the most recent message sent to the bot. */
  async discoverChatId() {
    const updates = await this.#call('getUpdates', { timeout: 0 });
    const last = [...updates].reverse().find((u) => u.message?.chat?.id);
    return last ? { chatId: String(last.message.chat.id), from: last.message.from?.username ?? last.message.from?.first_name ?? '' } : null;
  }
}

export const approvalKeyboard = (ep) => ({ inline_keyboard: [[{ text: '✅ Approve', callback_data: `ok:${ep}` }, { text: '✏️ Edit', callback_data: `edit:${ep}` }]] });
