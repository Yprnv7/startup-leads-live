// Pre-write sanitization shared across main and RTI scrapers so serialized JSON
// always upholds test_rti_data.py and test_site_integrity.py invariants.

const EMAIL_RE = /^[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}$/i;
const BAD_EMAIL_RE = /\.(png|jpe?g|gif|svg|webp|avif|css|js)$|@(?:sentry|.*\.sentry\.io|wixpress\.com|example\.(?:com|org)|domain\.com|email\.com|yourdomain|company\.com|2x\.|3x\.)|^(?:u00|x22)|noreply|no-reply|donotreply/i;
const US_TEXT_RE = /\b(?:united states|usa)\b/i;
const US_LITERAL_RE = /(?:"(?:United States|USA)"|\bUnited States\b|\bUSA\b)/g;

export function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_RE.test(email.trim()) && !BAD_EMAIL_RE.test(email.trim());
}

export function isValidPhone(phone) {
  if (typeof phone !== 'string') return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 9 && digits.length <= 15 && !/^(\d)\1+$/.test(digits);
}

export function isValidLinkedIn(url) {
  return typeof url === 'string' && /linkedin\.com\//i.test(url);
}

function scrubDisallowedText(text, indiaRe) {
  if (typeof text !== 'string') return text;
  let cleaned = text.replace(US_LITERAL_RE, '').replace(/\s{2,}/g, ' ').trim();
  if (indiaRe && indiaRe.test(cleaned)) cleaned = '';
  return cleaned;
}

function sanitizeContactList(contacts, indiaRe) {
  if (!Array.isArray(contacts)) return [];
  return contacts.map((p) => {
    const next = { ...p };
    if (next.location && (US_TEXT_RE.test(next.location) || (indiaRe && indiaRe.test(next.location)))) {
      delete next.location;
    }
    if (next.email && !isValidEmail(next.email)) {
      delete next.email;
      delete next.emailCheck;
    }
    if (next.phone && !isValidPhone(next.phone)) {
      delete next.phone;
    }
    if (next.linkedin && !isValidLinkedIn(next.linkedin)) {
      delete next.linkedin;
    }
    return next;
  });
}

function sanitizeChannels(channels) {
  if (!channels || typeof channels !== 'object') return channels;
  const next = { ...channels };
  if (Array.isArray(next.emails)) {
    next.emails = next.emails.filter((e) => e && isValidEmail(e.email));
  }
  if (Array.isArray(next.phones)) {
    next.phones = next.phones.filter((ph) => ph && isValidPhone(ph.phone));
  }
  if (next.social && typeof next.social === 'object') {
    const social = { ...next.social };
    if (social.linkedin && !isValidLinkedIn(social.linkedin)) delete social.linkedin;
    next.social = social;
  }
  return next;
}

/**
 * Enforces geography, tech-role, and contact invariants in place on db before disk write.
 */
export function sanitizeDb(db, opts = {}) {
  const {
    validRegions = [],
    validCountries = null,
    regionOf = {},
    wide = {},
    isTech = null,
    indiaRe = null,
    allowGlobalRegion = true,
  } = opts;

  const isAllowedPlace = (place) => {
    if (!place || place === 'United States' || place === 'USA' || place === 'India') return false;
    if (validCountries) return validCountries.includes(place);
    if (regionOf[place] && (!validRegions.length || validRegions.includes(regionOf[place]))) return true;
    return Boolean(wide[place]?.covers?.some((r) => !validRegions.length || validRegions.includes(r)));
  };

  const keptCompanies = [];
  for (const c of db.companies || []) {
    const nextJobs = [];
    for (const j of c.jobs || []) {
      if (!j || !j.title) continue;
      if (isTech && !isTech(j)) continue;
      const places = (j.places || []).filter(isAllowedPlace);
      if (!places.length) continue;
      const regions = [...new Set(places.flatMap((p) => (regionOf[p] ? [regionOf[p]] : wide[p]?.covers || [])).filter((r) => !validRegions.length || validRegions.includes(r)))];
      const nextJob = { ...j, places, regions };
      if (nextJob.location && (US_TEXT_RE.test(nextJob.location) || (indiaRe && indiaRe.test(nextJob.location)))) {
        const cleanedLoc = scrubDisallowedText(nextJob.location, indiaRe);
        if (cleanedLoc) nextJob.location = cleanedLoc;
        else nextJob.location = places.join(', ');
      }
      nextJobs.push(nextJob);
    }
    if (!nextJobs.length) continue;

    c.jobs = nextJobs;
    c.contacts = sanitizeContactList(c.contacts, indiaRe);
    if (c.channels) c.channels = sanitizeChannels(c.channels);
    if (c.linkedin && !isValidLinkedIn(c.linkedin)) delete c.linkedin;
    if (c.location && (US_TEXT_RE.test(c.location) || (indiaRe && indiaRe.test(c.location)))) {
      const cleaned = scrubDisallowedText(c.location, indiaRe);
      if (cleaned) c.location = cleaned;
      else delete c.location;
    }
    if (c.hq && (US_TEXT_RE.test(c.hq) || (indiaRe && indiaRe.test(c.hq)))) {
      const cleaned = scrubDisallowedText(c.hq, indiaRe);
      if (cleaned) c.hq = cleaned;
      else delete c.hq;
    }

    const open = c.jobs.filter((j) => j.status === 'open' && !j.dup);
    c.openJobs = open.length;
    c.openInternships = open.filter((j) => j.type === 'internship').length;
    c.status = open.length ? 'open' : 'closed';

    const placesFrom = c.jobs.some((j) => j.status === 'open') ? c.jobs.filter((j) => j.status === 'open') : c.jobs;
    c.places = [...new Set(placesFrom.flatMap((j) => j.places || []))].filter(isAllowedPlace);

    if (c.country && !isAllowedPlace(c.country)) {
      c.country = c.places[0] || null;
    }
    const allowedRegions = allowGlobalRegion ? [...validRegions, 'Global'] : validRegions;
    if (c.region && allowedRegions.length && !allowedRegions.includes(c.region)) {
      const primaryPlace = c.country || c.places[0];
      c.region = (primaryPlace && regionOf[primaryPlace]) || (allowGlobalRegion ? 'Global' : validRegions[0] || null);
    }
    keptCompanies.push(c);
  }

  db.companies = keptCompanies;
  const liveIds = new Set(keptCompanies.map((c) => c.id));
  const titlesByCo = new Map(keptCompanies.map((c) => [c.id, new Set(c.jobs.map((j) => j.title))]));
  if (Array.isArray(db.events)) {
    db.events = db.events.filter((e) => liveIds.has(e.companyId) && (!e.job || titlesByCo.get(e.companyId)?.has(e.job)));
  }

  db.meta = db.meta || {};
  db.meta.countries = [...new Set(keptCompanies.flatMap((c) => c.jobs.flatMap((j) => j.places || [])))]
    .filter(isAllowedPlace)
    .sort((a, b) => a.localeCompare(b, 'en'));
  db.meta.totals = {
    ...(db.meta.totals || {}),
    companies: keptCompanies.length,
    openCompanies: keptCompanies.filter((c) => c.status === 'open').length,
    closedCompanies: keptCompanies.filter((c) => c.status !== 'open').length,
    openJobs: keptCompanies.reduce((n, c) => n + c.openJobs, 0),
    openInternships: keptCompanies.reduce((n, c) => n + c.openInternships, 0),
    contacts: keptCompanies.reduce((n, c) => n + (c.contacts?.length || 0), 0),
    emails: keptCompanies.reduce((n, c) => n + (c.contacts || []).filter((p) => p.email).length + (c.channels?.emails?.length || 0), 0),
    phones: keptCompanies.reduce((n, c) => n + (c.contacts || []).filter((p) => p.phone).length + (c.channels?.phones?.length || 0), 0),
  };
  return db;
}
