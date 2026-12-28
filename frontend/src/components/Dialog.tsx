// The app's own confirm / question / message box, used instead of the browser's confirm(), prompt() and alert():
// same look as the rest of the app, can't be blocked by the browser, Esc or "Go back" cancels, Enter confirms.
//   if (!(await ask('Cancel INV-2026-00012? Its items go back into stock.'))) return;
//   const why = await askText('Reason for cancelling', { placeholder: 'Entered by mistake' });
import { useEffect, useRef, useState } from 'react';
import { api } from '../app/api';

type Req = { message: string; title?: string; ok?: string; danger?: boolean; input?: { value: string; placeholder?: string; secret?: boolean }; info?: boolean;
  done: (v: string | boolean | null) => void };
let open: (r: Req) => void = () => {};

// Undoing actions get the red button; everything else the normal one.
const risky = (m: string) => /^(cancel|delete|remove|stop|close the|close this|write off|undo|confirm the opening)/i.test(m.trim());
// A question's first line is its title when the message has more after a blank line.
const split = (m: string) => { const [head, ...rest] = m.split(/\n\s*\n/); return rest.length ? { title: head, message: rest.join('\n\n') } : { message: m }; };

export const ask = (message: string, o: { ok?: string; danger?: boolean; title?: string } = {}) =>
  new Promise<boolean>((done) => open({ ...split(message), ...o, danger: o.danger ?? risky(message), done: (v) => done(v === true) }));

export const askText = (message: string, defaultValue = '', o: { ok?: string; placeholder?: string; secret?: boolean } = {}) =>
  new Promise<string | null>((done) => open({ ...split(message), ok: o.ok, danger: risky(message), input: { value: defaultValue, placeholder: o.placeholder, secret: o.secret },
    done: (v) => done(typeof v === 'string' ? v : null) }));

// Runs a request; if the server says it needs a manager's approval (over a limit set in Setup), asks who approves and the
// manager PIN, then sends it again with them. Returns null when the user goes back.
export async function withApproval<T>(send: (approval?: { pin: string; approved_by: string }) => Promise<T>): Promise<T | null> {
  try { return await send(); } catch (e) {
    const err = e as Error & { data?: { approval?: boolean } };
    if (!err.data?.approval) throw e;
    const approved_by = await askText(`${err.message}\n\nWho approves it?`, '', { ok: 'Next', placeholder: "Manager's name" });
    if (!approved_by) return null;
    const pin = await askText('Manager PIN', '', { ok: 'Approve', secret: true });
    if (!pin) return null;
    return send({ pin, approved_by });
  }
}

// Manager approval at the till (Setup → Rules): sends the request; if the server asks for the manager's PIN, asks it
// and sends again. keep holds the PIN for the rest of a bill ("one approval covers the bill"). null = cancelled, else { value }.
export type TillApproval = { pin: string; reason: string };
export async function withPin<T>(send: (a?: TillApproval) => Promise<T>, keep?: { current: TillApproval | null }): Promise<{ value: T } | null> {
  try { return { value: await send(keep?.current ?? undefined) }; } catch (e) {
    const err = e as Error & { data?: { approval?: boolean } };
    if (!err.data?.approval) throw e;
    const pin = await askText(err.message, '', { ok: 'Approve', secret: true, placeholder: 'Manager PIN' });
    if (!pin) return null;
    const a = { pin, reason: '' };
    const value = await send(a);
    if (keep) keep.current = a;
    return { value };
  }
}

// The manager PIN for a big step, asked only when the shop has one. null = cancelled.
export async function managerPin(): Promise<string | null> {
  const f = await api<{ has_pin: boolean }>('/foundation').catch(() => ({ has_pin: false }));
  return f.has_pin ? askText('Manager PIN', '', { ok: 'Confirm', secret: true }) : '';
}

export const tell = (message: string) => new Promise<void>((done) => open({ ...split(message), info: true, done: () => done() }));

export function DialogHost() {
  const [q, setQ] = useState<Req[]>([]);
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const okBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { open = (r) => setQ((x) => [...x, r]); }, []);
  const r = q[0];
  useEffect(() => {
    if (!r) return;
    setText(r.input?.value ?? '');
    setTimeout(() => (r.input ? field.current?.select() : okBtn.current?.focus()), 0);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true);
  }, [r]);
  if (!r) return null;
  function close(v: string | boolean | null) { r.done(v); setQ((x) => x.slice(1)); }
  return (
    <div className="backdrop" onClick={() => close(null)}>
      <form className="modal ask" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-text"
        onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); close(r.input ? text : true); }}>
        <h2 id="ask-title">{r.title ?? (r.info ? 'Please note' : r.message)}</h2>
        {(r.title || r.info) && <p id="ask-text" className="ask-text">{r.message}</p>}
        {r.input && <input ref={field} type={r.input.secret ? 'password' : 'text'} autoComplete="off" value={text} placeholder={r.input.placeholder} aria-label={r.title ?? r.message} onChange={(e) => setText(e.target.value)} />}
        <div className="row tight ask-actions">
          {!r.info && <button type="button" onClick={() => close(null)}>Go back</button>}
          <button ref={okBtn} type="submit" className={r.danger ? 'danger-btn' : 'primary'}>{r.ok ?? (r.info ? 'OK' : r.danger ? 'Yes, do it' : 'Yes')}</button>
        </div>
      </form>
    </div>
  );
}
