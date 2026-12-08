// Kansas county records: links to each county's appraiser (parcel search) and register of
// deeds, for staff to look up a property and paste the legal description and parcel ID back.
// Every address below was checked on 2026-12-08 (the page loaded and was the county's own office
// or search). Counties not listed get the Kansas County Appraisers Association directory.
// Some county search sites ask the visitor to accept terms first, and register-of-deeds
// document images are often behind a paid subscription; the links say so where we know it.

export interface CountyLink {
  label: string;
  url: string;
  note?: string;
}

export const COUNTY_LINKS: Record<string, CountyLink[]> = {
  sedgwick: [
    { label: "Property tax and appraisal search", url: "https://ssc.sedgwickcounty.org/propertytax/" },
    { label: "County Appraiser's Office", url: "https://sedgwickcounty.org/appraiser" },
    { label: "Register of Deeds: online land records", url: "https://www.sedgwickcounty.org/register-of-deeds/online-land-record-search/", note: "Online document search is by paid subscription (Laredo or Tapestry)." },
  ],
  johnson: [
    { label: "Land records search (AIMS)", url: "https://ims.jocogov.org/locationservices/", note: "Search by address, owner, property ID or KUPN." },
    { label: "County Appraiser: property data", url: "https://jocogov.org/department/appraiser/property-data" },
  ],
  shawnee: [
    { label: "Real estate search (Appraiser)", url: "https://ares.sncoapps.us/", note: "Asks you to accept terms first. Search by owner, address, parcel ID or QuickRef." },
    { label: "County Appraiser's Office", url: "https://www.snco.gov/ap/" },
    { label: "Register of Deeds", url: "https://www.snco.gov/rd/", note: "Recorded documents are searched through LandRecords.com." },
  ],
  wyandotte: [{ label: "Unified Government real property value and tax search", url: "https://appr.wycokck.org" }],
  douglas: [
    { label: "Property search", url: "https://propertyinfo.dgcoks.gov/" },
    { label: "County Appraiser", url: "https://www.dgcoks.gov/appraiser" },
  ],
  reno: [
    { label: "Maps and parcel information (parcel search)", url: "https://renocountyks.gov/Maps-Parcel-Information" },
    { label: "County Appraiser", url: "https://www.renocountyks.gov/appraiser" },
  ],
  harvey: [{ label: "Appraiser: real estate (parcel search link)", url: "https://harveycounty.com/departments/appraiser/real-estate.html", note: "Choose Public Access on the search site." }],
};

export const KANSAS_FALLBACK: CountyLink[] = [
  { label: "Kansas county appraisers directory (Kansas County Appraisers Association)", url: "https://www.kscaa.net/county-appraisers-2/county-appraisers/", note: "Find the county appraiser's contact details and website." },
];

export function countyLinks(county: string | null | undefined): { county: string | null; known: boolean; links: CountyLink[] } {
  const key = String(county ?? "").toLowerCase().replace(/\s+county$/, "").trim();
  const links = COUNTY_LINKS[key];
  return { county: key ? key.replace(/\b\w/g, (c) => c.toUpperCase()) : null, known: !!links, links: links ? [...links, ...KANSAS_FALLBACK] : KANSAS_FALLBACK };
}
