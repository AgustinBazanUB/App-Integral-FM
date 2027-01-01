import { createHash } from "node:crypto";
import { activeStockReservations, reservationPatch } from "../../../../src/shared/stockReservations.mjs";
import { shippingError } from "../../../../src/shared/shippingDomain.mjs";
import {
  isActiveWebStock,
  loadWebChannel,
  originKey,
  originStockPath,
  resolveChannelOrigins,
} from "./channelService.mjs";

export function ecommerceMovementId(requestId, productId, origin) {
  const productHash = createHash("sha256").update(productId).digest("hex").slice(0, 20);
  const originHash = createHash("sha256").update(originKey(origin)).digest("hex").slice(0, 12);
  return "ecommerce_" + requestId + "_" + productHash + "_" + originHash;
}

function assertStock(condition, message) {
  if (!condition) throw shippingError(message);
}

export async function planDeferredWebStock({ transaction, shipment, sale, origin, profile, env, now }) {
  const orderPath = "orders/" + shipment.orderId;
  const order = (await transaction.getDocument(orderPath))?.data;
  const paymentApproved = ["approved", "simulated_approved"].includes(order?.paymentStatus);
  assertStock(order?.stockCommitMode === "deferred" && order.status === "confirmed" && paymentApproved &&
    order.reservationStatus === "awaiting_origin" && order.saleId === shipment.saleId &&
    order.shipmentId === shipment.id && order.channelId === shipment.channelId,
    "El pedido no conserva una reserva pagada para imputar.");
  assertStock(sale.sourceType === "ecommerce" && sale.orderId === shipment.orderId &&
    sale.paymentStatus === order.paymentStatus, "La venta no corresponde al pedido pagado.");
  const channel = await loadWebChannel({ env, getDocument: transaction.getDocument, requireActive: false });
  assertStock(channel, "El canal web no está configurado.");
  const configured = await resolveChannelOrigins(channel, { env, ...transaction, now });
  const selectedKey = originKey(origin);
  assertStock(configured.some(source => originKey(source) === selectedKey), "El origen no está habilitado para el canal web.");

  const operations = [];
  const movementIds = [];
  for (const item of order.items) {
    const allocations = item.reservationAllocations || [];
    assertStock(allocations.length === 1 && originKey(allocations[0]) === selectedKey &&
      allocations[0].quantity === item.quantity, "La reserva no corresponde al local seleccionado. Revisá el pedido.");
    const path = originStockPath(origin, item.productId);
    const stock = (await transaction.getDocument(path))?.data;
    const holds = activeStockReservations(stock, now);
    assertStock(holds[shipment.orderId]?.quantity === item.quantity, item.name + ": falta la reserva pagada.");
    const previousStock = stock.currentStock;
    const updated = reservationPatch(stock, shipment.orderId, null, now);
    const currentStock = previousStock - item.quantity;
    assertStock(isActiveWebStock(stock) && Number.isSafeInteger(previousStock) && currentStock >= updated.reservedQuantity,
      item.name + ": el local no tiene unidades físicas suficientes para el pedido.");
    const movementId = ecommerceMovementId(order.idempotencyKey, item.productId, origin);
    movementIds.push(movementId);
    operations.push({
      type: "update", path,
      data: { ...updated, currentStock, updatedAt: now, lastSaleId: shipment.saleId, lastMovementId: movementId },
    });
    operations.push({
      type: "create", path: "stockMovements/" + movementId,
      data: {
        sourceType: "ecommerce", inventoryType: origin.type, inventoryId: origin.id,
        ...(origin.type === "warehouse" ? { warehouseId: origin.id, warehouseName: origin.name } : { locationId: origin.id, locationName: origin.name }),
        orderId: shipment.orderId, saleId: shipment.saleId, shipmentId: shipment.id,
        productId: item.productId, productName: item.name, type: "sale", qty: -item.quantity,
        previousStock, newStock: currentStock, reason: "Origen confirmado para venta Ecommerce",
        userId: profile.id, userName: profile.name || "Gestión",
        simulated: sale.simulated === true,
        ...(sale.testData ? { testData: true, paymentEnvironment: sale.paymentEnvironment || null } : {}),
        createdAt: now,
      },
    });
  }

  const originFields = { stockOriginType: origin.type, stockOriginId: origin.id, stockOriginName: origin.name, stockCommitState: "committed" };
  const saleItems = sale.items.map(item => ({
    ...item, stockAllocations: [{ type: origin.type, id: origin.id, name: origin.name, quantity: item.qty }],
  }));
  const items = order.items.map(({ reservationAllocations, ...item }) => ({
    ...item, stockAllocations: [{ type: origin.type, id: origin.id, name: origin.name, quantity: item.quantity }],
  }));
  operations.push(
    { type: "update", path: orderPath, data: { ...originFields, items, reservationStatus: "consumed", updatedAt: now } },
    { type: "update", path: "sales/" + shipment.saleId, data: { ...originFields, items: saleItems, updatedAt: now } },
  );
  return { operations, movementIds, originFields, saleItems };
}
