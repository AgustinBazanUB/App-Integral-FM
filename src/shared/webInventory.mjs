import { activeStockReservations } from "./stockReservations.mjs";

const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit",
});

export const argentinaSaleDay = now => dateFormat.format(now);

// Unpaid holds consume today's capacity even across midnight. Paid holds
// protect physical stock only. The sale already consumed quota on approval.
export function webInventory(stock, settings = {}, now = new Date(), excludeOrderId = null) {
  const holds = Object.values(activeStockReservations(stock || {}, now, excludeOrderId));
  let reserved = 0, pending = 0;
  for (const hold of holds) {
    reserved += hold.quantity;
    if (!hold.paid) pending += hold.quantity;
  }
  const physical = stock && stock.active !== false && !stock.deleted && !stock.productDeleted
    ? Math.max(0, Number(stock.currentStock) || 0) : 0;
  return webBalance({ physical, reserved, pending }, settings, now);
}

export function webBalance({ physical, reserved, pending }, settings, now = new Date()) {
  const day = argentinaSaleDay(now);
  const sold = settings.salesDay === day ? settings.soldToday : 0;
  const limit = settings.dailyLimit;
  const remaining = limit == null ? null : Math.max(0, limit - sold - pending);
  const surplus = Math.max(0, physical - reserved - (settings.minimumRemainingStock ?? 0));
  return { day, sold, reserved, pending, remaining, physical,
    available: settings.enabled === false ? 0 : Math.min(surplus, remaining ?? surplus) };
}
