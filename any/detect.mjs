// Decide whether a session's final message needs you (a decision, an approval, a one-word reply).
// Pure function, no I/O. Tested in test/detect.test.mjs with planted positives and negatives.
//
// detect(message, { name }) -> { needs: boolean, reason: string }
// `name` (optional) is your first name, so "waits on <name>" counts like "waits on you".

// Strong signals: common reply conventions ("say all", one-word replies, "send it").
const STRONG = [
  // "Say **all**", "say all", "Say one", "say send it" (plain words only after "say":
  // "reply all" is an email verb, "say a few words" is prose)
  { re: /\bsay\s+\*{0,2}`?(?:all|one|two|three|four|five|yes|no|go|continue|both|none|stop|keep|hold|approve|send it)\b/i, why: 'one-word reply offer' },
  // "reply **december**", "say **glasses**", "type **yes**"
  { re: /\b(?:say|reply|answer|type)\s+\*\*`?[\w -]{1,24}`?\*\*/i, why: 'bolded reply word' },
  { re: /\b(?:reply|type)\s+["“']?(?:yes|no)\b/i, why: 'reply yes/no' },
  // "Send it = d-xxxx", "Should I send it?"
  { re: /\bsend it\s*=/i, why: 'send-it offer' },
  { re: /\bsend it\b[^.\n]{0,40}\?/i, why: 'send-it question' },
  // "wait for **render** (recommended) or **notes**"
  { re: /\*\*`?[\w -]{1,24}`?\*\*\s*\((?:recommended|default)\)/i, why: 'recommended option' },
  // "1. **`again`**: one more try" (a code-styled reply word inside bold)
  { re: /^\s*(?:\d+[.)]|[-*])\s*\*\*`[\w -]{1,24}`\*\*\s*[:\-–]/m, why: 'option list with reply words' },
];

// "1. **render**: ..." + "2. **notes**: ..." (two or more lowercase bolded options; a
// capitalized "- **Build**: passed" status bullet is not an option)
const OPTION_ITEM = /^\s*\d+[.)]\s*\*\*[a-z][\w-]{0,23}\*\*\s*[:\-–]/gm;

// Weak signals: phrases that say the session is waiting on you.
function weakSignals(name) {
  const who = name ? `you|${name}` : 'you';
  const whose = name ? `your|${name}'?s` : 'your';
  return [
    { re: new RegExp(`\\b(?:needs?|waiting (?:on|for)|waits? (?:on|for)|blocked on|up to)\\s+(?:${who})\\b`, 'i'), why: 'waits on you' },
    { re: new RegExp(`\\b(?:${whose}) (?:call|decision|choice|go-?ahead|ok|okay|yes|approval|answer|pick|press|word|input|turn)\\b`, 'i'), why: 'your call' },
    { re: /\b(?:want me to|should i|shall i|do you want|would you like|which (?:one|option|do you)|ok to|okay to|can i go ahead|go ahead\?)\b/i, why: 'asks permission' },
    { re: /\b(?:approve|pick one|choose one|let me know which|tell me which)\b/i, why: 'asks to pick' },
  ];
}

// Explicit "nothing for you" lines override weak signals (not strong ones).
const NEGATIVE = /\b(?:nothing (?:waits|is waiting|needs?) (?:on |for )?you|nothing (?:for you )?to do|no action (?:needed|required)|nothing needs you|nothing is (?:waiting|pending) on you|you don'?t need to do anything)\b/i;

const CONDITIONAL = /^(?:when|whenever|if|once|each time|every time|any time|anytime|as soon as)\b/i;

// The session is not done: its final message says work is still in flight ("the final check is
// running ... the clips still wait for **render** or **notes**"). A session with work running is
// not "done and needs your decision"; it calls when the work ends and the ask still stands.
const IN_FLIGHT = /\b(?:is|are|still|now)\s+(?:still\s+)?(?:running|in progress|building|deploying|rendering|uploading|transcribing|re-?running)\b|\b(?:running|working) in the background\b|\bwhen (?:it|they|that|this|the \w+) (?:finishes|finish|lands|land|is done|are done|comes back|completes)\b|\b(?:after that|then) it comes to me\b|\bI(?:'ll| will) (?:report|tell you|let you know|come back|ping you|check back)\b|\b(?:wakes|wake|notifies|notify|tells|tell) me (?:when|on|once)\b|\bstill (?:pending|going)\b|\b(?:expected|eta|likely) (?:around|at|by) \d/i;
const NEGATED = /\b(?:nothing|no|not|none|nobody|never|n't|no longer)\b[^.!?\n]{0,25}$/i;

/** True if the message says work is still running (and not "nothing is running"). */
export function saysStillWorking(message) {
  const text = stripNoise(message);
  const re = new RegExp(IN_FLIGHT.source, 'gi');
  for (const m of text.matchAll(re)) {
    const before = text.slice(Math.max(0, m.index - 30), m.index);
    if (!NEGATED.test(before)) return true;
  }
  return false;
}

/** Remove fenced code blocks (handoff paste prompts) and quoted lines. */
export function stripNoise(text) {
  return String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n');
}

/** The last few non-empty lines, where a question to you would sit. */
function tailLines(text, n) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.slice(-n).join('\n');
}

export function detect(message, { name = '' } = {}) {
  const raw = String(message || '');
  if (!raw.trim()) return { needs: false, reason: 'empty' };
  const text = stripNoise(raw);
  const tail = tailLines(text, 6);

  for (const s of STRONG) if (s.re.test(text)) return { needs: true, reason: s.why };
  if ((text.match(OPTION_ITEM) || []).length >= 2) return { needs: true, reason: 'numbered reply options' };

  const negative = NEGATIVE.test(text);

  // A closing question: the last line (or the last sentence of it) ends in "?".
  const lastLine = tailLines(text, 1).replace(/[*_`)\]\s]+$/g, '');
  if (/\?$/.test(lastLine) && !negative) return { needs: true, reason: 'closing question' };

  if (!negative) {
    // Weak phrases count only in the last two sentences, and never in a sentence that only
    // describes how something works ("When a session needs your decision, ..."): a message
    // explaining /call-me-any itself must not call.
    const sentences = tail.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean).slice(-2);
    const asks = sentences.filter((s) => !CONDITIONAL.test(s.replace(/^[*_`>\-\s]+/, ''))).join('\n');
    for (const w of weakSignals(name)) if (w.re.test(asks)) return { needs: true, reason: w.why };
  }
  return { needs: false, reason: negative ? 'says nothing waits on you' : 'no ask found' };
}
