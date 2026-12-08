// Tone, pace and well-known texts for the text-to-speech route.
// Live 2026-12-08: "generate a spoken audio clip of the Gettysburg Address
// with a somber tone, spoken at a moderate pace" produced 109 characters (the
// request itself, spoken), no tone, and an answer that said neither what was
// spoken nor how.

const TONE_RE = /\b(?:in\s+an?\s+|with\s+an?\s+|spoken\s+(?:in|with)\s+an?\s+|using\s+an?\s+|an?\s+)?((?:[a-z]+-)?[a-z]+(?:\s+(?:and|but)\s+[a-z]+)?)\s+tone\b/i;
const TONE_ADVERB_RE = /\b(cheerfully|sadly|somberly|solemnly|calmly|warmly|excitedly|angrily|gently|seriously|dramatically|enthusiastically|softly)\b/i;
const PACE_RE = /\b(?:at\s+an?\s+|in\s+an?\s+)?(very slow|slow|slightly slow|moderate|medium|steady|measured|brisk|fast|quick|very fast)\s+(?:pace|speed|tempo|rate)\b|\b(slowly|quickly|rapidly)\b/i;

const NOT_A_TONE = new Set(['the', 'a', 'an', 'this', 'that', 'its', 'your', 'my', 'same', 'right', 'wrong']);

export function styleFrom(raw) {
  const text = String(raw ?? '');
  const toneMatch = TONE_RE.exec(text);
  let tone = toneMatch && !NOT_A_TONE.has(toneMatch[1].toLowerCase()) ? toneMatch[1].toLowerCase() : null;
  if (!tone) tone = TONE_ADVERB_RE.exec(text)?.[1]?.toLowerCase() ?? null;
  const paceMatch = PACE_RE.exec(text);
  const rawPace = paceMatch ? (paceMatch[1] ?? paceMatch[2]).toLowerCase() : null;
  const pace = ({ slowly: 'slow', quickly: 'fast', rapidly: 'fast' })[rawPace] ?? rawPace;
  return { tone, pace };
}

// The instruction the speech model follows before the words it reads.
export function styledText(text, { tone, pace }) {
  if (!tone && !pace) return text;
  const how = [tone ? `in a ${tone} tone` : null, pace ? `at a ${pace} pace` : null].filter(Boolean).join(' ');
  return `Say ${how}: ${text}`;
}

export function styleWords({ tone, pace }) {
  const parts = [tone ? `a ${tone} tone` : null, pace ? `a ${pace} pace` : null].filter(Boolean);
  return parts.join(' and ');
}

// Public-domain texts a caller may name without supplying the words.
const KNOWN = [
  {
    re: /\bgettysburg\s+address\b/i,
    name: 'the Gettysburg Address',
    text: 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal. '
      + 'Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure. We are met on a great battle-field of that war. We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live. It is altogether fitting and proper that we should do this. '
      + 'But, in a larger sense, we can not dedicate, we can not consecrate, we can not hallow this ground. The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract. The world will little note, nor long remember what we say here, but it can never forget what they did here. '
      + 'It is for us the living, rather, to be dedicated here to the unfinished work which they who fought here have thus far so nobly advanced. It is rather for us to be here dedicated to the great task remaining before us, that from these honored dead we take increased devotion to that cause for which they gave the last full measure of devotion, that we here highly resolve that these dead shall not have died in vain, that this nation, under God, shall have a new birth of freedom, and that government of the people, by the people, for the people, shall not perish from the earth.',
  },
  {
    re: /\bpreamble\b[^.]{0,40}\bconstitution\b|\bwe the people\b/i,
    name: 'the Preamble to the US Constitution',
    text: 'We the People of the United States, in Order to form a more perfect Union, establish Justice, insure domestic Tranquility, provide for the common defence, promote the general Welfare, and secure the Blessings of Liberty to ourselves and our Posterity, do ordain and establish this Constitution for the United States of America.',
  },
  {
    re: /\bpledge\s+of\s+allegiance\b/i,
    name: 'the Pledge of Allegiance',
    text: 'I pledge allegiance to the Flag of the United States of America, and to the Republic for which it stands, one Nation under God, indivisible, with liberty and justice for all.',
  },
];

// Only when the caller named the text and did not supply words of their own
// (a quoted passage or a long body wins).
export function knownText(raw) {
  const value = String(raw ?? '');
  if (/["“][^"”]{40,}["”]/.test(value)) return null;
  for (const k of KNOWN) if (k.re.test(value) && value.length < 400) return k;
  return null;
}
