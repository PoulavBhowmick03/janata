// What customers may see and what they are told it costs. Used by the bot and the owner's page.
import { norm } from "./search.js";

// Baby milk, baby food and feeding bottles. The Infant Milk Substitutes Act 1992 (section 4)
// bars inducements to promote their sale, so these never get a discounted price.
// Matched by product name, so a brand that is not listed here would be missed.
const INFANT = new RegExp("(^|[\\s(])(CERELAC|NESTUM|CEREGROW|LACTOGEN|NAN(?=\\s|$)|NANPRO|NANGROW|LACTOGROW|" +
  "APTAGROW|DEXOLAC|SIMILAC|ISOMIL|ENFAMIL|ENFAGROW|APTAMIL|LACTODEX|FAREX|NUSOBEE|ZERODAC|NEOCATE|SIMYL|" +
  "FEEDER|FEEDING BOTTLE|NIPPLE|TEAT(?=\\s|$)|INFANT FORMULA)");
const INJECTION = /(^|\s)(INJ|VIAL|AMP|VACCINE|INFUSION)(?=[\s.]|$)/;

export const isInfantProduct = (name) => INFANT.test(name);
export const isInjection = (name) => INJECTION.test(name);

export const MAX_DISCOUNT = 80;

export const emptyDiscounts = () => ({ all: 0, company: {}, brand: {}, item: {} });

// The owner's own choice always wins. Until he has chosen, a suggested item is shown only
// while showSuggested is on (testing); everything else stays hidden.
export function isShown(name, approvals, suggested, showSuggested) {
  if (Object.hasOwn(approvals, name)) return approvals[name] === true;
  return showSuggested && suggested.has(name);
}

// The medicine's own discount first, then brand (longest match), then company, then all.
export function ruleFor(name, company, d) {
  if (Object.hasOwn(d.item, name)) return d.item[name];
  const n = norm(name);
  let best = null;
  let bestLength = 0;
  for (const [brand, pct] of Object.entries(d.brand)) {
    if (brand.length > bestLength && (n === brand || n.startsWith(brand + " "))) {
      best = { pct };
      bestLength = brand.length;
    }
  }
  if (best) return best;
  if (company && Object.hasOwn(d.company, company)) return { pct: d.company[company] };
  return { pct: d.all };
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
