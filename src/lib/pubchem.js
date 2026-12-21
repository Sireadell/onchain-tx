// Chemical registry lookups. An extraction question that asks for a PubChem
// CID, formula or InChIKey wants the registry's facts, not the names that
// happen to appear in the sentence.

const BASE = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name';
const PROPS = 'IUPACName,MolecularFormula,MolecularWeight,ExactMass,SMILES,InChIKey';

// The chemical a registry question is about, or null when it is not one.
export function chemicalAsked(text) {
  const str = String(text ?? '');
  if (!/pubchem|\bCID\b|inchikey|\bSMILES\b|molecular formula|chemical identity/i.test(str)) return null;
  const quoted = /[`"“']([A-Za-z0-9][A-Za-z0-9 ,()-]{2,60}?)[`"”']/.exec(str);
  if (quoted) return quoted[1].trim();
  const named = /\b(?:for|mentions|specifies|substance|compound)\s+([a-z0-9][a-z0-9 ()-]{2,60}?)\s*(?::|—|–| - )/i.exec(str);
  return named ? named[1].trim() : null;
}

export async function lookupChemical(name) {
  const res = await fetch(`${BASE}/${encodeURIComponent(name)}/property/${PROPS}/JSON`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) return null;
  const hit = (await res.json())?.PropertyTable?.Properties?.[0];
  return hit ?? null;
}

export function chemicalSentence(name, hit) {
  return `${name}: PubChem CID ${hit.CID}; IUPAC name ${hit.IUPACName}; molecular formula ${hit.MolecularFormula}; `
    + `molar mass ${hit.MolecularWeight} g/mol; exact mass ${hit.ExactMass} Da; SMILES ${hit.SMILES}; InChIKey ${hit.InChIKey}. `
    + `Source: NIH PubChem (pubchem.ncbi.nlm.nih.gov/compound/${hit.CID}).`;
}
