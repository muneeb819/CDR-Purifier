/**
 * Spec §4.3 normalization. Originals are never overwritten: every function returns the normalized value plus the
 * steps applied, which are stored in leads.normalization as transformation history.
 */
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";
import { lookupAreaCode } from "@/lib/areacodes";

export const LEAD_FIELDS = [
  "first_name", "last_name", "full_name", "phone", "secondary_phone", "email", "address", "city", "state", "zip",
  "country", "dob", "lead_source", "source_id", "campaign_id", "consent_date", "consent_type", "consent_source",
  "consent_evidence",
] as const;
export type LeadField = (typeof LEAD_FIELDS)[number];

const SYNONYMS: Record<LeadField, string[]> = {
  first_name: ["first_name", "firstname", "first", "fname", "given_name"],
  last_name: ["last_name", "lastname", "last", "lname", "surname", "family_name"],
  full_name: ["full_name", "fullname", "name", "contact_name", "customer_name"],
  phone: ["phone", "phone_number", "phonenumber", "primary_phone", "mobile", "cell", "telephone", "tel", "number", "phone1"],
  secondary_phone: ["secondary_phone", "alt_phone", "phone2", "alternate_phone", "other_phone", "work_phone"],
  email: ["email", "email_address", "e_mail", "mail"],
  address: ["address", "address1", "street", "street_address", "address_line_1"],
  city: ["city", "town"],
  state: ["state", "province", "region", "st"],
  zip: ["zip", "zipcode", "zip_code", "postal_code", "postcode", "postal"],
  country: ["country", "country_code"],
  dob: ["dob", "date_of_birth", "birthdate", "birth_date"],
  lead_source: ["lead_source", "source", "vendor"],
  source_id: ["source_id", "lead_id", "external_id", "record_id", "vendor_lead_code"],
  campaign_id: ["campaign_id", "campaign"],
  consent_date: ["consent_date", "optin_date", "opt_in_date", "consent_at", "tcpa_date"],
  consent_type: ["consent_type", "optin_type"],
  consent_source: ["consent_source", "optin_url", "opt_in_url", "consent_url"],
  consent_evidence: ["consent_evidence", "trustedform", "trusted_form_url", "jornaya", "leadid_token", "certificate_url"],
};

const key = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Suggest header -> field mapping from common column names. */
export function suggestMapping(headers: string[]): Record<string, LeadField | "custom" | "ignore"> {
  const used = new Set<string>();
  const out: Record<string, LeadField | "custom" | "ignore"> = {};
  for (const h of headers) {
    const k = key(h);
    const f = (Object.keys(SYNONYMS) as LeadField[]).find((f) => !used.has(f) && SYNONYMS[f].includes(k));
    if (f) used.add(f);
    out[h] = f ?? "custom";
  }
  return out;
}

export type Step = string;
export type Norm<T = string | null> = { value: T; steps: Step[] };

export type PhoneNorm = {
  raw: string | null;
  e164: string | null;
  national: string | null;
  extension: string | null;
  valid: boolean;
  numberType: string | null;
  country: string | null;
  region: string | null;
  error: string | null;
  steps: Step[];
};

/** libphonenumber-js does the parsing; we add NANP area-code → state for jurisdiction. */
export function normalizePhone(input: unknown, defaultCountry = "US"): PhoneNorm {
  const raw = input == null ? null : String(input).trim();
  const base: PhoneNorm = {
    raw, e164: null, national: null, extension: null, valid: false, numberType: null, country: null, region: null,
    error: null, steps: [],
  };
  if (!raw) return { ...base, error: "missing" };
  const steps: Step[] = [];
  let s = raw;
  // pull an extension off before parsing: "x123", "ext. 123", "#123"
  let extension: string | null = null;
  const ext = s.match(/(?:\s*(?:ext\.?|extension|x|#)\s*)(\d{1,7})\s*$/i);
  if (ext && s.replace(ext[0], "").replace(/\D/g, "").length >= 10) {
    extension = ext[1];
    s = s.slice(0, ext.index).trim();
    steps.push("extension separated");
  }
  const cleaned = s.replace(/[^\d+]/g, "");
  if (cleaned !== s) steps.push("formatting characters removed");
  if (/[a-z]/i.test(s.replace(/ext|x/gi, ""))) return { ...base, extension, steps, error: "contains letters" };
  let digits = cleaned;
  // a bare 11-digit number starting with 1 is NANP with the country code
  if (!digits.startsWith("+") && digits.length === 11 && digits.startsWith("1") && defaultCountry === "US") {
    digits = "+" + digits;
    steps.push("NANP country code detected");
  }
  const parsed = parsePhoneNumberFromString(digits, defaultCountry as CountryCode);
  if (!parsed) return { ...base, extension, steps, error: "unparseable" };
  steps.push(`parsed with libphonenumber (${parsed.country ?? defaultCountry})`);
  const valid = parsed.isValid();
  const e164 = parsed.number;
  const national = parsed.nationalNumber;
  let region: string | null = null;
  if (parsed.countryCallingCode === "1" && national.length === 10) {
    const ac = lookupAreaCode(national.slice(0, 3));
    region = ac && ac.country !== "TF" ? ac.stateCode : null;
  }
  const type = parsed.getType() ?? null;
  return {
    raw, e164: valid ? e164 : null, national: valid ? national : null, extension: extension ?? parsed.ext ?? null,
    valid, numberType: type ? type.toLowerCase() : "unknown", country: parsed.country ?? null, region,
    error: valid ? null : parsed.isPossible() ? "invalid numbering plan" : "wrong length", steps,
  };
}

const PREFIXES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "rev", "sir"]);
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "esq"]);

/** Consistent capitalization that keeps O'Brien, McDonald, van der Berg and hyphenated names intact. */
export function capName(s: string): string {
  return s
    .toLowerCase()
    .split(/(\s+|-|')/)
    .map((part, i, arr) => {
      if (/^\s+$|^-$|^'$/.test(part) || !part) return part;
      if (i > 0 && ["van", "von", "der", "de", "la", "du", "da", "di"].includes(part) && arr.length > 2) return part;
      if (/^mc[a-z]/.test(part)) return "Mc" + part.charAt(2).toUpperCase() + part.slice(3);
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("");
}

export function normalizeName(input: unknown): Norm {
  if (input == null || String(input).trim() === "") return { value: null, steps: [] };
  const steps: Step[] = [];
  let s = String(input).normalize("NFC");
  if (s !== String(input)) steps.push("unicode NFC");
  const t = s.replace(/\s+/g, " ").trim();
  if (t !== s) steps.push("whitespace trimmed");
  s = t;
  const c = capName(s);
  if (c !== s) steps.push("capitalization normalized");
  return { value: c, steps };
}

/** Split "Dr. Mary Ann O'Neil Jr." conservatively: prefix/suffix aside, last token is the last name. */
export function splitFullName(full: string): { prefix?: string; first: string | null; last: string | null; suffix?: string } {
  const parts = full.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  let prefix: string | undefined, suffix: string | undefined;
  if (parts.length && PREFIXES.has(parts[0].toLowerCase())) prefix = parts.shift();
  if (parts.length > 1 && SUFFIXES.has(parts[parts.length - 1].toLowerCase())) suffix = parts.pop();
  if (!parts.length) return { prefix, first: null, last: null, suffix };
  if (parts.length === 1) return { prefix, first: capName(parts[0]), last: null, suffix };
  return { prefix, first: capName(parts.slice(0, -1).join(" ")), last: capName(parts[parts.length - 1]), suffix };
}

const STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT",
  delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA",
  "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  "puerto rico": "PR", guam: "GU", "virgin islands": "VI",
};
export const STATE_CODES = new Set(Object.values(STATES));

export function normalizeState(input: unknown): Norm {
  if (input == null || String(input).trim() === "") return { value: null, steps: [] };
  const s = String(input).trim();
  const up = s.toUpperCase().replace(/\./g, "");
  if (STATE_CODES.has(up)) return { value: up, steps: up !== s ? ["uppercased"] : [] };
  const code = STATES[s.toLowerCase().replace(/\s+/g, " ")];
  if (code) return { value: code, steps: ["state name → USPS code"] };
  return { value: s, steps: ["unrecognized state kept as-is"] };
}

export function normalizeZip(input: unknown, country = "US"): Norm & { valid: boolean } {
  if (input == null || String(input).trim() === "") return { value: null, steps: [], valid: false };
  const s = String(input).trim();
  if (country === "US") {
    let d = s.replace(/[^\d]/g, "");
    const steps: Step[] = [];
    if (d.length === 4) {
      d = "0" + d; // spreadsheets drop the leading zero of New England ZIPs
      steps.push("leading zero restored");
    }
    if (d.length === 9) return { value: `${d.slice(0, 5)}-${d.slice(5)}`, steps: [...steps, "ZIP+4 formatted"], valid: true };
    if (d.length === 5) return { value: d, steps, valid: true };
    return { value: s, steps: ["invalid ZIP kept as-is"], valid: false };
  }
  return { value: s.toUpperCase(), steps: [], valid: s.length >= 3 };
}

export function normalizeCountry(input: unknown, dflt = "US"): Norm {
  if (input == null || String(input).trim() === "") return { value: dflt, steps: [`defaulted to project country ${dflt}`] };
  const s = String(input).trim().toUpperCase();
  const map: Record<string, string> = { USA: "US", "UNITED STATES": "US", "UNITED STATES OF AMERICA": "US", CANADA: "CA", CAN: "CA" };
  if (map[s]) return { value: map[s], steps: ["country name → ISO code"] };
  return { value: s.length === 2 ? s : s, steps: [] };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
export function normalizeEmail(input: unknown): Norm & { valid: boolean } {
  if (input == null || String(input).trim() === "") return { value: null, steps: [], valid: false };
  const s = String(input).trim();
  const v = s.toLowerCase();
  return { value: v, steps: v !== s ? ["trimmed and lowercased"] : [], valid: EMAIL_RE.test(v) };
}

export function normalizeAddress(input: unknown): Norm {
  if (input == null || String(input).trim() === "") return { value: null, steps: [] };
  const s = String(input);
  const t = s.replace(/\s+/g, " ").trim();
  return { value: t, steps: t !== s ? ["whitespace collapsed"] : [] };
}

export function parseDate(input: unknown): Date | null {
  if (input == null || input === "") return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  const s = String(input).trim();
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (us) {
    const y = us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3]);
    const d = new Date(Date.UTC(y, Number(us[1]) - 1, Number(us[2]), Number(us[4] ?? 0), Number(us[5] ?? 0), Number(us[6] ?? 0)));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type NormalizedLead = {
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  email: string | null;
  emailValid: boolean;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  zipValid: boolean;
  country: string;
  dob: string | null;
  leadSource: string | null;
  sourceId: string | null;
  campaignId: string | null;
  phone: PhoneNorm;
  secondary: PhoneNorm | null;
  consent: { date: Date | null; type: string | null; source: string | null; evidence: string | null } | null;
  custom: Record<string, unknown>;
  history: Record<string, { from: unknown; to: unknown; steps: Step[] }>;
};

/** Map one raw row with a header→field mapping, then normalize every field. */
export function normalizeRow(
  row: Record<string, unknown>,
  mapping: Record<string, string>,
  defaults: { country?: string } = {},
): NormalizedLead {
  const f: Partial<Record<LeadField, unknown>> = {};
  const custom: Record<string, unknown> = {};
  for (const [h, v] of Object.entries(row)) {
    const target = mapping[h] ?? "custom";
    if (target === "ignore") continue;
    if (target === "custom") {
      if (v !== "" && v != null) custom[h] = v;
    } else if (f[target as LeadField] == null || f[target as LeadField] === "") f[target as LeadField] = v;
  }
  const history: NormalizedLead["history"] = {};
  const track = <T,>(field: string, from: unknown, n: { value: T; steps: Step[] }) => {
    if (n.steps.length) history[field] = { from, to: n.value, steps: n.steps };
    return n.value;
  };

  const country = track("country", f.country, normalizeCountry(f.country, defaults.country ?? "US")) as string;
  let firstName = track("first_name", f.first_name, normalizeName(f.first_name));
  let lastName = track("last_name", f.last_name, normalizeName(f.last_name));
  let fullName = track("full_name", f.full_name, normalizeName(f.full_name));
  if (fullName && !firstName && !lastName) {
    const sp = splitFullName(fullName);
    firstName = sp.first;
    lastName = sp.last;
    history.first_name = { from: f.full_name, to: firstName, steps: ["split from full name"] };
    history.last_name = { from: f.full_name, to: lastName, steps: ["split from full name"] };
  }
  if (!fullName && (firstName || lastName)) fullName = [firstName, lastName].filter(Boolean).join(" ");
  const email = normalizeEmail(f.email);
  track("email", f.email, email);
  const zip = normalizeZip(f.zip, country);
  track("zip", f.zip, zip);
  const phone = normalizePhone(f.phone, country);
  if (phone.steps.length) history.phone = { from: phone.raw, to: phone.e164, steps: phone.steps };
  const secondary = f.secondary_phone ? normalizePhone(f.secondary_phone, country) : null;
  const consentDate = parseDate(f.consent_date);
  const hasConsent = consentDate || f.consent_type || f.consent_source || f.consent_evidence;
  return {
    firstName, lastName, fullName,
    email: email.value, emailValid: email.valid,
    address: track("address", f.address, normalizeAddress(f.address)),
    city: track("city", f.city, normalizeName(f.city)),
    state: track("state", f.state, normalizeState(f.state)),
    zip: zip.value, zipValid: zip.valid, country,
    dob: f.dob ? String(f.dob).trim() : null,
    leadSource: f.lead_source ? String(f.lead_source).trim() : null,
    sourceId: f.source_id ? String(f.source_id).trim() : null,
    campaignId: f.campaign_id ? String(f.campaign_id).trim() : null,
    phone, secondary,
    consent: hasConsent
      ? {
          date: consentDate,
          type: f.consent_type ? String(f.consent_type) : null,
          source: f.consent_source ? String(f.consent_source) : null,
          evidence: f.consent_evidence ? String(f.consent_evidence) : null,
        }
      : null,
    custom, history,
  };
}
