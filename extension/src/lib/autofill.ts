import { answerFields, Profile } from './profile';

/**
 * Autofill with review. Nothing is filled without the user seeing it first:
 *   1. scanForm runs in the page (activeTab: only the tab Jobly was opened on, only when asked) and lists its fields.
 *   2. proposeAnswers, in the extension, pairs fields with profile answers. The user reviews and edits them in the popup.
 *   3. fillForm runs in the page and fills only the approved fields. Jobly never presses Submit.
 * scanForm and fillForm are injected with chrome.scripting, so they must be self-contained (no imports or outside names).
 */

export interface ScannedField {
  id: string;            // data-jobly-field on the element
  label: string;
  /** 'custom': a dropdown built from buttons and lists (Workday and others); listed for the user to answer, never filled. */
  kind: 'text' | 'textarea' | 'select' | 'radio' | 'file' | 'checkbox' | 'custom';
  type: string;          // input type
  options: string[];     // select options or radio labels
  required: boolean;
  filled: boolean;       // already has a value
}

export interface ScanResult { fields: ScannedField[]; frames: string[] }

export function scanForm(): ScanResult {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').replace(/[*✱]/g, '').trim().replace(/^required\.\s*/i, '');
  // An icon's fallback text ("SVGs not supported…") is not part of the question
  const textOf = (el: Element | null | undefined) => {
    if (!el?.querySelector('svg, style, script, noscript')) return el?.textContent;
    const copy = el.cloneNode(true) as Element; copy.querySelectorAll('svg, style, script, noscript').forEach((n) => n.remove()); return copy.textContent;
  };
  // Only fields a person can see get filled. A page that hides fields (tiny, see-through, clipped or moved off the page)
  // to collect details nobody typed gets nothing. File inputs are often hidden behind an "Attach" button, so they pass.
  const visible = (el: Element): boolean => {
    if ((el as HTMLInputElement).type === 'file') return true;
    // Styled radios and checkboxes hide the real input behind a visible label: the label decides
    const t = (el as HTMLInputElement).type;
    if ((t === 'radio' || t === 'checkbox') && !seen(el)) {
      const id = (el as HTMLElement).id;
      const label = (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null) ?? el.closest('label');
      return !!label && seen(label);
    }
    return seen(el);
  };
  const seen = (el: Element): boolean => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    // Tiny on purpose: a text field narrower than 20px or shorter than 12px isn't meant to be typed in (a checkbox can be 12px)
    const box = (el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio';
    if (r.width < (box ? 8 : 20) || r.height < (box ? 8 : 12)) return false;
    if (r.right + window.scrollX < 0 || r.bottom + window.scrollY < 0) return false;            // moved off the page
    if (/rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip) || /inset\(50%\)|circle\(0/.test(cs.clipPath)) return false;
    for (let n: Element | null = el, i = 0; n && i < 12; n = n.parentElement, i++) {
      const c = getComputedStyle(n);
      if (Number.parseFloat(c.opacity) < 0.1 || c.visibility === 'hidden') return false;   // see-through, itself or a parent
    }
    return true;
  };
  const labelOf = (el: HTMLElement): string => {
    const id = el.getAttribute('id');
    if (id) { const l = document.querySelector(`label[for="${CSS.escape(id)}"]`); if (l) return clean(textOf(l)); }
    const by = el.getAttribute('aria-labelledby');
    if (by) { const t = by.split(/\s+/).map((x) => textOf(document.getElementById(x)) ?? '').join(' '); if (clean(t)) return clean(t); }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'));
    const wrap = el.closest('label'); if (wrap) return clean(textOf(wrap));
    // Hiring systems often put the question in a nearby element rather than a <label>.
    let node: Element | null = el;
    for (let i = 0; i < 4 && node; i++) {
      node = node.parentElement;
      const q = node?.querySelector('label, legend, .application-label, [class*="label" i], [class*="question" i]');
      if (q && !q.contains(el) && clean(textOf(q))) return clean(textOf(q)).slice(0, 200);
    }
    return clean(el.getAttribute('placeholder') || el.getAttribute('name') || '');
  };
  // A star in the visible label marks a required question even when the field itself doesn't say so
  const starred = (el: HTMLElement) => {
    const id = el.getAttribute('id');
    const l = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) || el.closest('label') || el.closest('fieldset')?.querySelector('legend');
    return !!l && /[*✱]/.test(l.textContent ?? '');
  };
  const out: ScannedField[] = [];
  const seenRadio = new Set<string>();
  let n = 0;
  document.querySelectorAll('input, textarea, select').forEach((node) => {
    const el = node as HTMLInputElement;
    const type = (el.getAttribute('type') || el.tagName.toLowerCase()).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search'].includes(type) || el.disabled || el.readOnly || !visible(el)) return;
    if (type === 'radio') {
      const name = el.name; if (!name || seenRadio.has(name)) return; seenRadio.add(name);
      const group = Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(name)}"]`));
      const legend = textOf(el.closest('fieldset')?.querySelector('legend'));
      const id = `jf${n++}`; group.forEach((r) => r.setAttribute('data-jobly-field', id));
      out.push({ id, label: clean(legend) || labelOf(el.closest('fieldset') as HTMLElement ?? el), kind: 'radio', type, options: group.map((r) => labelOf(r)), required: group.some((r) => r.required) || starred(el), filled: group.some((r) => r.checked) });
      return;
    }
    const id = `jf${n++}`;
    el.setAttribute('data-jobly-field', id);
    const kind: ScannedField['kind'] = el.tagName === 'TEXTAREA' ? 'textarea' : el.tagName === 'SELECT' ? 'select' : type === 'file' ? 'file' : type === 'checkbox' ? 'checkbox' : 'text';
    const options = kind === 'select' ? Array.from((el as unknown as HTMLSelectElement).options).map((o) => clean(o.textContent)).filter(Boolean) : [];
    out.push({ id, label: labelOf(el), kind, type, options, required: el.required || el.getAttribute('aria-required') === 'true' || starred(el), filled: kind === 'file' ? !!el.files?.length : kind === 'checkbox' ? el.checked : !!el.value });
  });
  // Dropdowns built from a button and a list can't be set reliably from outside; list them so the user answers them
  document.querySelectorAll<HTMLElement>('[aria-haspopup="listbox"], [role="combobox"]:not(input):not(select)').forEach((el) => {
    if (!visible(el) || el.closest('[data-jobly-field]') || el.querySelector('input, select')) return;
    const id = `jf${n++}`;
    el.setAttribute('data-jobly-field', id);
    const text = clean(el.textContent);
    out.push({ id, label: labelOf(el), kind: 'custom', type: 'custom', options: [], required: el.getAttribute('aria-required') === 'true' || starred(el), filled: !!text && !/^(select|choose|--|please)/i.test(text) });
  });
  // Many career sites embed the real form from a hiring system in a frame Chrome won't let Jobly read; offer to open it.
  const frames = Array.from(document.querySelectorAll('iframe')).map((f) => f.src)
    .filter((src) => /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|personio\.|keka\.com|darwinbox\.|oraclecloud\.com/.test(src)).slice(0, 3);
  return { fields: out.slice(0, 120), frames };
}

export interface FillItem { id: string; kind: ScannedField['kind']; value: string }
export interface ResumePayload { name: string; type: string; data: string }

export async function fillForm(items: FillItem[], resume: ResumePayload | null): Promise<{ filled: number; failed: string[] }> {
  let filled = 0; const failed: string[] = [];
  const setNative = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    // Sites built with React ignore plain .value writes; the prototype setter plus input/change events reach them.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // A dropdown built from a button and a list (Workday and others): open it, click the matching option, check it took
  const pickCustom = async (button: HTMLElement, value: string): Promise<boolean> => {
    const want = norm(value);
    button.click();
    for (let i = 0; i < 15; i++) {
      await wait(80);
      const id = button.getAttribute('aria-controls') || button.getAttribute('aria-owns');
      const scope: ParentNode = (id && document.getElementById(id)) || document;
      const options = Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')).filter((o) => o.offsetParent !== null);
      if (!options.length) continue;
      const match = options.find((o) => norm(o.textContent ?? '') === want) ?? options.find((o) => norm(o.textContent ?? '').startsWith(want));
      if (!match) { button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); return false; }
      match.click();
      await wait(60);
      return norm(button.textContent ?? '').includes(want) || match.getAttribute('aria-selected') === 'true';
    }
    return false;
  };
  for (const item of items) {
    const els = Array.from(document.querySelectorAll<HTMLInputElement>(`[data-jobly-field="${item.id}"]`));
    const el = els[0];
    if (!el) { failed.push(item.id); continue; }
    try {
      if (item.kind === 'file') {
        if (!resume) { failed.push(item.id); continue; }
        const bytes = Uint8Array.from(atob(resume.data.split(',').pop() ?? ''), (c) => c.charCodeAt(0));
        const dt = new DataTransfer(); dt.items.add(new File([bytes], resume.name, { type: resume.type }));
        el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (item.kind === 'select') {
        const sel = el as unknown as HTMLSelectElement;
        const want = norm(item.value);
        const opt = Array.from(sel.options).find((o) => norm(o.textContent ?? '') === want) ?? Array.from(sel.options).find((o) => norm(o.textContent ?? '').startsWith(want) || (want.length > 2 && norm(o.textContent ?? '').includes(want)));
        if (!opt) { failed.push(item.id); continue; }
        setNative(sel, opt.value);
      } else if (item.kind === 'radio') {
        const want = norm(item.value);
        const radio = els.find((r) => { const id = r.id; const l = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent : r.closest('label')?.textContent; return norm(l ?? r.value) === want || norm(r.value) === want; });
        if (!radio) { failed.push(item.id); continue; }
        radio.click();
      } else if (item.kind === 'custom') {
        if (!(await pickCustom(el as unknown as HTMLElement, item.value))) { failed.push(item.id); continue; }
      } else if (item.kind === 'checkbox') {
        if ((item.value === 'yes') !== el.checked) el.click();
      } else {
        setNative(el, item.value);
      }
      el.style.outline = '2px solid #18181b'; el.style.outlineOffset = '2px';
      filled++;
    } catch { failed.push(item.id); }
  }
  return { filled, failed };
}

/** Which profile answer a question asks for. First match wins, so the specific patterns come first. */
const RULES: [RegExp, string][] = [
  [/first\s*name|given\s*name|forename|preferred\s*first/, 'first_name'],
  [/last\s*name|surname|family\s*name/, 'last_name'],
  [/^(your\s*)?(full\s*)?name$|full\s*name|legal\s*name|^name\b/, 'full_name'],
  [/e-?mail/, 'email'],
  [/phone|mobile|telephone|contact\s*number/, 'phone'],
  [/linked\s*in/, 'linkedin'],
  [/git\s*hub/, 'github'],
  [/portfolio|behance|dribbble/, 'portfolio'],
  [/website|personal\s*site|blog|other\s*(url|link)/, 'website'],
  [/sponsor/, 'needs_sponsorship'],
  [/authori[sz]|legally\s*(able|eligible)|right\s*to\s*work|eligible\s*to\s*work/, 'work_authorization'],
  [/years?\s*(of)?\s*(relevant\s*)?experience|how\s*many\s*years/, 'years_experience'],
  [/salary|compensation|pay\s*expect|desired\s*pay|expected\s*(ctc|pay)/, 'salary_expectation'],
  [/notice\s*period|when\s*can\s*you\s*start|start\s*date|availability/, 'notice_period'],
  [/current\s*(company|employer)|company\s*name|most\s*recent\s*(company|employer)/, 'current_company'],
  [/current\s*(job\s*)?(title|role|position)|job\s*title|headline/, 'current_title'],
  [/^(city|location)\b|current\s*location|where\s*(are\s*you|do\s*you)\s*(based|live|located)|^address/, 'location'],
  [/cover\s*letter|why\s*(do\s*you\s*want|are\s*you\s*interested|this\s*role|us)|tell\s*us\s*about\s*yourself|about\s*you|summary|additional\s*information/, 'summary'],
];

export interface Proposal { field: ScannedField; answerId: string | null; value: string; include: boolean }

/** Pairs each scanned field with an answer. Fields Jobly can't answer are listed too, so the user sees what is left. */
export function proposeAnswers(fields: ScannedField[], profile: Profile, hasResume: boolean): Proposal[] {
  const answers = new Map(answerFields(profile).map((a) => [a.id, a.value]));
  return fields.map((field) => {
    const label = field.label.toLowerCase();
    if (field.kind === 'file') {
      const isResume = /resume|cv|curriculum/.test(label) || !/cover/.test(label);
      return { field, answerId: isResume && hasResume ? 'resume' : null, value: isResume && hasResume ? 'Your resume file' : '', include: isResume && hasResume && !field.filled };
    }
    if (field.kind === 'checkbox') return { field, answerId: null, value: '', include: false }; // consent boxes stay the user's call
    if (field.kind === 'custom') {
      // Its options can't be read before opening it, so only yes/no questions the profile answers are proposed
      if (/sponsor/.test(label) && profile.needs_sponsorship) return { field, answerId: 'needs_sponsorship', value: profile.needs_sponsorship === 'yes' ? 'Yes' : 'No', include: !field.filled };
      if (/authori[sz]|legally|right\s*to\s*work|eligible\s*to\s*work/.test(label) && profile.work_authorization) return { field, answerId: 'work_authorization', value: 'Yes', include: !field.filled };
      return { field, answerId: null, value: '', include: false };
    }
    const rule = RULES.find(([re]) => re.test(label));
    let id = rule?.[1] ?? null;
    let value = id ? answers.get(id) ?? '' : '';
    if (id === 'work_authorization' && (field.kind === 'select' || field.kind === 'radio')) value = profile.work_authorization ? 'Yes' : '';
    if (id === 'needs_sponsorship' && !(field.kind === 'select' || field.kind === 'radio')) value = answers.get('needs_sponsorship') ?? '';
    if (id === 'website' && !value) value = answers.get('portfolio') ?? '';
    // Choices: only propose an answer that is one of the options.
    if ((field.kind === 'select' || field.kind === 'radio') && value) {
      const opt = field.options.find((o) => o.toLowerCase() === value.toLowerCase()) ?? field.options.find((o) => o.toLowerCase().startsWith(value.toLowerCase()));
      value = opt ?? '';
    }
    if (!value) id = null;
    return { field, answerId: id, value, include: !!value && !field.filled };
  });
}
