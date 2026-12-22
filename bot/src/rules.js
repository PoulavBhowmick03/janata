// What customers may see and what they are told it costs. Used by the bot and the owner's page.
import { norm } from "./search.js";

// Baby milk, baby food and feeding bottles. The Infant Milk Substitutes Act 1992 (section 4)
// bars inducements to promote their sale, so these never get a discounted price.
// Matched by product name, so a brand that is not listed here would be missed.
const INFANT = new RegExp("(^|[\\s(])(CERELAC|NESTUM|CEREGROW|LACTOGEN|NAN(?=\\s|$)|PRENAN|NANPRO|NANGROW|LACTOGROW|" +
  "APTAGROW|DEXOLAC|SIMILAC|ISOMIL|ENFAMIL|ENFAGROW|APTAMIL|LACTODEX|FAREX|NUSOBEE|ZERODAC|NEOCATE|SIMYL|" +
  "FEEDER|FEEDING BOTTLE|NIPPLE|TEAT(?=\\s|$)|INFANT FORMULA)");
const INJECTION = new RegExp("(^|\\s)(INJ|INJECTION|VIAL|AMP|VACCINE|INFUSION|CARTR?IDGE|PENFILL|SOLOSTAR|FLEXPEN|KWIKPEN|\\d{2,}U)(?=[\\s.]|$)|" +
  "ACTRAPID|MIXTARD|INSUGEN|LUPISULIN|BASUGINE|BASALOG|LANTUS|HUMALOG|NOVORAPID|NOVOMIX|HUMINSULIN|INSULIN");
// Bandages, thermometers, test kits and other devices. Meta names these as products a business
// may not sell on WhatsApp.
const DEVICE = new RegExp("BAND ?AID|BANDAGE|HANSAPLAST|LEUKOPLAST|MICROPORE|PLASTER|CR[AE]PE|GAUZE|COTTON(?! BUDS)|SYRING|NEEDLE|" +
  "BD GLIDE|GLOVES|MASK|CATHETER|UROBAG|BEDPAN|KNEE ?CAP|SLING|TENNIS ?ELBOW|BRACE|TYNOR|\\bBELT|STOCKINET|MATTRESS|" +
  "HOT (BAG|PAD)|THERMOM|SPHYGMO|BLOOD PRES|OXIMETER|WEIGHT SCALE|ACCU ?CHEK|ACCUSURE|LANCETS?(?! TAB)|TEST STRIP|" +
  "PREGNANCY|PREGA ?NEWS|PREGAMONTH|I KNOW|ACCURATE (ADVANCE|PREG)|NEBULI|SPACER|REVOLIZER|LUPIHALER|ROTAHALER|COLLECTION POT");

export const isInfantProduct = (name) => INFANT.test(name);
// Everyday goods that are not medicines, by brand. Customers see these unless the owner hides
// them. Everything else stays hidden until he shows it. Left out on purpose: medicated soaps and
// shampoos, condoms, devices, and drinks for small children, mothers or diabetes.
const EVERYDAY = new RegExp("^(JOHNSONS? |PAMPERS |LIFE?FREE |KARE IN |NOT ?OUT |ADULT DIAPER |HICKS ADULT PAMPERS |STAYFREE |" +
  "WHISPER |SOFY |CAREFREE |LUVLAP WIPES|HIMALAYA (BABY (CREAM|GHEE|HAIR|LOTION|MASSAGE|POWDER|SHAMPOO|SOAP)|GENT[LE]+ ?BABY|" +
  "CREAME BABY|HEAD TO TOE|TOOTHPASTE|GIFTSET|REFRESH BABYWASH)|DERMADEW (BABY|SOAP|SHAMPOO|FACE WASH|GLOW|LITE)|" +
  "CLEAN & CLEAR |CETAPHIL (BAR|GENTLE CLEANSER)|LIFEBOUY |VIM |DETOL SOAP|XTREME HAND SANITIZER|" +
  "HORLICKS (1KG|500GM|LITE|PROTEIN|GROWTH|STRENGTH|RTD)|WOMEN HORLICKS|ENSURE (CHOCOLATE|VANIL)|PROTINEX (CHOC|VANIL)|" +
  "DABUR HONEY|SUGARFREE NATURA|SENSODYNE |LISTERINE |ORAL B |PEPSODENT |PARODONTAX |MORISON TOOTH BRUSH|MORISONS BUDS|" +
  "YOUNIFLOSS|GILLETTE |WILKINSON |MAGGI |NESCAFE |NESTLE MUNCH|NERSTLE MILKYBAR)");
export const isEveryday = (name) => EVERYDAY.test(name) && !isInfantProduct(name);

export const isInjection = (name) => INJECTION.test(name);

// Why a product can never be shown to customers, or "" when the owner may choose.
export function blockedReason(name) {
  if (isInfantProduct(name)) return "baby";
  if (isInjection(name)) return "injection";
  return DEVICE.test(name) ? "device" : "";
}

export const MAX_DISCOUNT = 80;

// combo is one type from one company, keyed "COMPANY|Type".
export const emptyDiscounts = () => ({ all: 0, type: {}, company: {}, combo: {}, brand: {}, item: {} });

// The stock list has no type column, so the type is read from the product name. First match wins.
const word = (list) => new RegExp("(?<![A-Z])(" + list + ")(?![A-Z])");
const TYPES = [
  ["Injections", word("INJ|INJECTION|VIAL|AMP|VACCINE|INFUSION|SOLOSTAR|PENFILL|FLEXPEN|KWIKPEN")],
  ["Baby care", word("BABY|BABYRUB|JOHNSONS|PAMPERS|HUGGIES|DIAPERS?|LUVLAP|MORISONS?|NESTLE")],
  ["Pads and hygiene", word("WHISPER|STAYFREE|SOFY|PADS?|PANTS?|ADULT|WIPES|SANITIZER|CONDOM")],
  ["Eye and ear", word("EYE|EAR|EYEDROPS?|EARDROPS?|TEARS")],
  ["Inhalers and nasal", word("INHAL[AE]R|INH|ROTACAPS?|RESPULES?|NASAL|TRANSCAPS?|REDICAPS?|ROTAHALER|NEBULI[SZ]ER|SYNCHROBREATH?E?|CIPHALER|SPACER|TRANSPACER")],
  ["Tablets", word("TABLETS?|TABS?|DT")],
  ["Capsules", word("CAPSULES?|CAPS?")],
  ["Mouth and teeth", word("PASTE|TOOTHPASTE|TOOTHBRUSH|TOOTH|BRUSH|GARGLE|MOUTHWASH|MOUTH|SENSODYNE|LISTERINE|LOGENGE|LOGENCE|LOZENGES?")],
  ["Syrups and liquids", word("SYP|SYRUP|SUSP|SUSPENSION|LIQUID|LIQ|SOLUTION|SOLN|TONIC|EXPECTORANT")],
  ["Drops", word("DROPS?")],
  ["Health drinks and food", word("HORLICKS|ENSURE|PEDIASURE|PROTINEX|GLUCON|ORSL|ELECTRAL|SUGARFREE|BOURNVITA|COMPLAN|HONEY|ORS")],
  ["Hair, face and soap", word("SOAP|SHAMPOO|WASH|FACEWASH|FACE|OIL|SERUM|SUNSCREEN|SPF|TALC|BAR|TONER|CONDITIONER")],
  ["Creams, gels and sprays", word("CREAM|GEL|OINT|OINTMENT|LOTION|BALM|SPRAY|ROLLON|JELLY|VAPORUB|MALAM|ULTRAGEL|TUBE|BOROLINE|AMRUTANJAN|VASELINE|IODEX|OMNIGEL|EMULGEL|LOTIION|ITCH GUARD|RING GUARD")],
  ["Powders and sachets", word("POWDER|SACHETS?|GRANULES|CHURNA")],
  ["Dressings and devices", word("BANDAGE|BANDAID|SYRINGE?|KIT|COTTON|GAUZE|GLOVES?|MASK|NEEDLES?|STRIPS?|TEST|CATHETER|THERMOMETER|BELT|TAPE|PLASTER|CREPE|LANCETS?|MICROPORE|KNEECAP|SLING|ELBOW|BRACE|TYNOR|SUPPORT|BEDPAN|MATTRESS|POT|PATCH|DISPOVAN|ACCUCHEK")],
];
export const TYPE_NAMES = [...TYPES.map((t) => t[0]), "Other"];
export function typeOf(name) {
  if (isInfantProduct(name)) return "Baby care";
  const hit = TYPES.find((t) => t[1].test(name));
  return hit ? hit[0] : "Other";
}

// The owner's own choice always wins. Until he has chosen, everyday goods are shown, a suggested
// medicine is shown only while showSuggested is on (testing), and everything else stays hidden.
// A medicine outside those lists also needs his word that the pack has no Rx mark ("checked").
export const needsPackCheck = (name, suggested) => !suggested.has(name) && !isEveryday(name);
export function isShown(name, { approvals, checked }, suggested, showSuggested) {
  if (blockedReason(name)) return false;
  if (Object.hasOwn(approvals, name)) {
    return approvals[name] === true && (checked[name] === true || !needsPackCheck(name, suggested));
  }
  return isEveryday(name) || (showSuggested && suggested.has(name));
}

// The narrowest rule wins: the medicine itself, then brand (longest match), then one type from
// one company, then the company, then the type, then everything. `from` says which one it was.
export function ruleFor(name, company, d) {
  if (Object.hasOwn(d.item, name)) return { ...d.item[name], from: "item" };
  const n = norm(name);
  let best = null;
  let bestLength = 0;
  for (const [brand, pct] of Object.entries(d.brand)) {
    if (brand.length > bestLength && (n === brand || n.startsWith(brand + " "))) {
      best = { pct, from: "brand" };
      bestLength = brand.length;
    }
  }
  if (best) return best;
  const type = typeOf(name);
  const combo = company + "|" + type;
  if (company && Object.hasOwn(d.combo, combo)) return { pct: d.combo[combo], from: "combo" };
  if (company && Object.hasOwn(d.company, company)) return { pct: d.company[company], from: "company" };
  if (Object.hasOwn(d.type, type)) return { pct: d.type[type], from: "type" };
  return { pct: d.all, from: "all" };
}

// Shop price for one MRP, or 0 when it is simply the MRP. A fixed price never goes above MRP.
function shopPrice(mrp, rule) {
  const raw = typeof rule.price === "number" ? Math.min(rule.price, mrp) : mrp * (1 - (rule.pct || 0) / 100);
  const price = Math.round(raw * 100) / 100;
  return price < mrp ? price : 0;
}

// [low, high] shop prices for a product whose MRP runs from lo to hi, or null for no discount.
export function shopPrices(name, company, lo, hi, discounts) {
  if (!(lo > 0) || isInfantProduct(name)) return null;
  const rule = ruleFor(name, company, discounts);
  const a = shopPrice(lo, rule);
  const b = shopPrice(hi, rule);
  return a || b ? [a || lo, b || hi] : null;
}
