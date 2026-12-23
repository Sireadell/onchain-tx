// GS1 check digit arithmetic for GTIN-8, UPC-A (GTIN-12), EAN-13 and GTIN-14.
const NAMES = { 8: 'GTIN-8', 12: 'UPC-A/GTIN-12', 13: 'EAN-13/GTIN-13', 14: 'GTIN-14' };

export function checkDigit(body) {
  // Counted from the right, the digits weigh 3, 1, 3, 1 and so on.
  const sum = [...body].reverse().reduce((t, d, i) => t + Number(d) * (i % 2 ? 1 : 3), 0);
  return { sum, digit: (10 - (sum % 10)) % 10 };
}

// Answers only when the question is about the check digit and carries exactly
// one full code. Anything else is a question about the item itself.
export function barcodeAnswer(text) {
  const t = String(text ?? '');
  if (!/\bcheck[\s-]?(?:digit|sum)\b/i.test(t)) return null;
  const codes = [...new Set((t.match(/(?<![\w.-])\d(?:[ -]?\d){7,13}(?![\w-]|\.\d)/g) ?? [])
    .map((c) => c.replace(/\D/g, '')).filter((c) => NAMES[c.length]))];
  if (codes.length !== 1) return null;
  const code = codes[0];
  const given = Number(code.at(-1));
  const { sum, digit } = checkDigit(code.slice(0, -1));
  const valid = given === digit;
  const answer = `${valid ? 'Valid' : 'Invalid'} check digit: ${NAMES[code.length]} ${code} ends in ${given}, and the calculated check digit is ${digit} `
    + `(weighted sum ${sum}, and ${sum} + ${digit} = ${sum + digit}, a multiple of 10). `
    + (valid
      ? 'This only shows the number is well formed. It does not prove the code was issued, who it is registered to, or that the item is genuine, because a counterfeit can copy a real barcode. '
      : 'The number is mistyped or was not issued as a standard code. That alone does not prove the item is counterfeit. ')
    + 'To confirm the manufacturer, look the code up in the GS1 registry (Verified by GS1) and compare the registered company with the brand on the product. The registry was not checked here.';
  return { code, valid, expected: digit, sum, answer };
}
