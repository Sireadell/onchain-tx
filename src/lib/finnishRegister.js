// Finland's company register is open. Without it a Finnish Business ID came
// from a model, which made one up.
export async function finnishCompany(name, fetchImpl = fetch) {
  const res = await fetchImpl(`https://avoindata.prh.fi/opendata-ytj-api/v3/companies?name=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;
  const plain = (v) => String(v ?? '').toLowerCase().replace(/[^a-zåäö0-9]+/g, '');
  const company = ((await res.json())?.companies ?? []).find((c) => c.names?.some((n) => !n.endDate && plain(n.name) === plain(name)));
  if (!company?.businessId?.value) return null;
  const industry = company.mainBusinessLine?.descriptions?.find((d) => d.languageCode === '3')?.description;
  const address = company.addresses?.[0];
  const city = address?.postOffices?.find((p) => p.languageCode === '1')?.city;
  return `Finnish Trade Register (PRH): ${name}, Business ID (Y-tunnus) ${company.businessId.value}${city ? `, registered city ${city}` : ''}${industry ? `, main industry ${industry} (${company.mainBusinessLine.type})` : ''}.`;
}
