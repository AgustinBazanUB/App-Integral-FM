import { webInventory } from "../../../../src/shared/webInventory.mjs";
import {
  loadWebChannel,
  orderReservationAllocations,
  originKey,
  resolveChannelOrigin,
  resolveChannelOrigins,
  originStockPath,
  webPricingStock,
  webStockAvailability,
} from "./channelService.mjs";
import { reservationPatch } from "../../../../src/shared/stockReservations.mjs";
import { preparePaidEcommerceFulfillment } from "../shipping.mjs";
import { prepareCommerceCustomer } from "./customerLink.mjs";
import {
  adminCommitDocuments,
  adminGetDocument,
  adminRunTransaction,
} from "../firestoreAdminRest.mjs";
import {
  commerceError,
  ecommerceLocationId,
  normalizeCheckoutItems,
  normalizeEcommerceRequestId,
  prepareAuthoritativeCheckout,
} from "./commerceDomain.mjs";
import { ecommerceMovementId } from "./deferredStock.mjs";
import { confirmPayment } from "./paymentContract.mjs";
import { normalizedRole } from "../../../../src/gestion/permissions.js";
import { paywayConfig, paywayAmount } from "./paywayGateway.mjs";

function saleCodeFor(requestId) {
  return `WEB-${requestId.slice(0, 24).toUpperCase()}`;
}

async function loadAuthoritativeInputs({
  requestedItems,
  locationId,
  origin,
  channel,
  orderItems,
  stockCommitMode,
  orderId,
  now,
  env,
  getDocument,
  listDocuments,
}) {
  const uniqueProductIds = [
    ...new Set(requestedItems.map((item) => item.productId)),
  ];
  const physicalStocksByPath = {};
  const settingsExist = new Set();
  const allocationsByProduct = {};
  const configuredSources = channel
    ? await resolveChannelOrigins(channel, { env, getDocument, listDocuments, now })
    : [origin];
  const configuredSourceKeys = new Set(configuredSources.map(originKey));
  const entries = await Promise.all(uniqueProductIds.map(async (productId) => {
    const productSnapshot = await getDocument(`products/${productId}`, { env });
    const settingSnapshot = channel
      ? await getDocument(`ecommerceProductSettings/${productId}`, { env })
      : null;
    if (settingSnapshot) settingsExist.add(productId);
    const promotionSnapshot = channel
      ? await getDocument(`ecommercePromotions/${productId}`, { env })
      : null;
    const item = orderItems.find((row) => row.productId === productId);
    const reserved = orderReservationAllocations({ stockCommitMode }, item || {});
    const allocationRows = reserved.length || stockCommitMode === "deferred"
      ? reserved
      : [{ type: origin?.type || "location", id: origin?.id || locationId, name: origin?.name || "", quantity: item?.quantity || 0 }];
    if (
      allocationRows.some((row) => !Number.isSafeInteger(row.quantity) || row.quantity <= 0)
      || new Set(allocationRows.map(originKey)).size !== allocationRows.length
      || allocationRows.reduce((sum, row) => sum + row.quantity, 0) !== Number(item?.quantity || 0)
    )
      throw commerceError("ecommerce-reservation-invalid", "La distribución de stock del pedido no coincide con sus cantidades.", 409);
    if (allocationRows.some((row) => !configuredSourceKeys.has(originKey(row))))
      throw commerceError("ecommerce-origin-not-authorized", "El pedido conserva una reserva en un origen que ya no está habilitado.", 409);
    const sourceRows = await Promise.all(configuredSources.map(async (source) => {
      const path = originStockPath(source, productId);
      const snapshot = await getDocument(path, { env });
      const stock = snapshot?.data || null;
      const available = webStockAvailability(stock, now, orderId);
      if (snapshot) physicalStocksByPath[path] = { snapshot, available };
      return { stock, available, preferred: originKey(source) === originKey(origin) };
    }));
    allocationsByProduct[productId] = allocationRows;
    const preferred = sourceRows.find((row) => row.preferred);
    const pricingStock = webPricingStock(channel, [preferred?.stock, ...sourceRows.map((row) => row.stock)]);
    const inventory = webInventory(preferred?.stock, settingSnapshot?.data, now, orderId);
    const available = sourceRows.reduce((sum, row) => sum + row.available, 0);
    const aggregateStock = {
      ...pricingStock,
      id: productId,
      currentStock: channel ? inventory.available : available,
    };
    return [
      productId,
      productSnapshot ? { ...productSnapshot.data, id: productId } : null,
      aggregateStock,
      settingSnapshot?.data || {},
      promotionSnapshot?.data || null,
    ];
  }));
  return {
    productsById: Object.fromEntries(
      entries
        .filter(([, product]) => product)
        .map(([id, product]) => [id, product]),
    ),
    stocksById: Object.fromEntries(
      entries
        .map(([id, , stock]) => [id, stock]),
    ),
    ecommerceSettingsById: Object.fromEntries(entries.map(([id, , , settings]) => [id, settings])),
    promotionsByProductId: Object.fromEntries(entries.filter(([, , , , promotion]) => promotion).map(([id, , , , promotion]) => [id, promotion])),
    settingsExist,
    allocationsByProduct,
    physicalStocksByPath,
  };
}

function publicOrder(orderId, order = {}) {
  return { ...order, id: orderId };
}

function normalizedOrderItems(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      productId: String(item.productId || ""),
      quantity: Number(item.quantity ?? item.qty),
      unitPrice: Number(item.unitPrice),
      subtotal: Number(item.subtotal),
      arcaVatRate: Number(item.arcaVatRate),
    }))
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

function assertCommercialSnapshotMatches(order, prepared) {
  if (
    Number(order.total) !== Number(prepared.total) ||
    Number(order.subtotal) !== Number(prepared.subtotal) ||
    Number(order.shippingAmount || 0) !== Number(prepared.shippingAmount || 0)
  ) {
    throw commerceError(
      "ecommerce-order-commercial-drift",
      "El precio o total cambió desde que se creó el pedido. Debe generarse un nuevo checkout.",
      409,
    );
  }
  const stored = normalizedOrderItems(order.items);
  const current = normalizedOrderItems(prepared.items);
  if (stored.length !== current.length) {
    throw commerceError(
      "ecommerce-order-commercial-drift",
      "Los productos del pedido cambiaron.",
      409,
    );
  }
  for (let index = 0; index < stored.length; index += 1) {
    const before = stored[index];
    const now = current[index];
    if (
      before.productId !== now.productId ||
      before.quantity !== now.quantity ||
      before.unitPrice !== now.unitPrice ||
      before.subtotal !== now.subtotal ||
      before.arcaVatRate !== now.arcaVatRate
    ) {
      throw commerceError(
        "ecommerce-order-commercial-drift",
        "El pedido ya no coincide con precio, cantidad o configuración fiscal autoritativa.",
        409,
      );
    }
  }
}

function actorIsAdmin(actor = {}) {
  return (
    actor.isAdmin === true ||
    ["admin", "general_admin"].includes(
      String(actor.role || "")
        .trim()
        .toLowerCase(),
    )
  );
}

function sameFinalPayment(order = {}, confirmation = {}) {
  return (
    order.paymentStatus === confirmation.paymentStatus &&
    order.paymentProvider === confirmation.paymentProvider &&
    order.paymentReference === confirmation.reference &&
    Boolean(order.saleId) ===
      ["approved", "simulated_approved"].includes(confirmation.paymentStatus)
  );
}

function paymentResult(orderId, order, { idempotent = false } = {}) {
  return {
    idempotent,
    order: publicOrder(orderId, order),
    saleId: order.saleId || null,
    paymentProvider: order.paymentProvider || null,
    paymentStatus: order.paymentStatus || "pending",
  };
}

export async function confirmEcommercePayment({
  orderId,
  idempotencyKey,
  provider,
  status,
  reference,
  actor = {},
  env = process.env,
  now = new Date(),
  getDocument = adminGetDocument,
  commitDocuments = adminCommitDocuments,
  listDocuments = async () => [],
} = {}) {
  if (
    getDocument === adminGetDocument &&
    commitDocuments === adminCommitDocuments
  ) {
    // Test-mode exceptions require injected adapters, never real Firestore.
    if (String(provider).toLowerCase() === "simulation" && (env.FIREBASE_PROJECT_ID !== "app-integral-fm-pruebas" || env.VITE_PREVIEW_FIREBASE_PROJECT_ID !== "app-integral-fm-pruebas" || env.ARCA_ENVIRONMENT !== "homologation")) throw commerceError("ecommerce-simulation-isolation-required", "Las simulaciones requieren Firebase de pruebas y ARCA homologación.",403);
    return adminRunTransaction(
      (transaction) =>
        confirmEcommercePayment({
          orderId,
          idempotencyKey,
          provider,
          status,
          reference,
          actor,
          env,
          now,
          ...transaction,
        }),
      { env },
    );
  }
  const safeOrderId = String(orderId || "").trim();
  if (!/^ecommerce_order_[A-Za-z0-9_-]{8,96}$/.test(safeOrderId)) {
    throw commerceError(
      "ecommerce-order-id-invalid",
      "El pedido Ecommerce no es válido.",
      400,
    );
  }
  const stableKey = normalizeEcommerceRequestId(idempotencyKey);
  const confirmation = confirmPayment({ provider, status, reference }, { env });
  if (confirmation.paymentProvider === "simulation" && !actorIsAdmin(actor)) {
    throw commerceError(
      "ecommerce-simulation-admin-required",
      "Sólo un administrador puede simular un pago aprobado.",
      403,
    );
  }

  const orderSnapshot = await getDocument(`orders/${safeOrderId}`, { env });
  const order = orderSnapshot?.data || null;
  if (!order || order.sourceType !== "ecommerce") {
    throw commerceError(
      "ecommerce-order-not-found",
      "El pedido Ecommerce no existe.",
      404,
    );
  }
  if (String(order.idempotencyKey || order.requestId || "") !== stableKey) {
    throw commerceError(
      "ecommerce-idempotency-conflict",
      "La clave de idempotencia no corresponde a este pedido.",
      409,
    );
  }
  const replay = sameFinalPayment(order, confirmation);
  if (
    !replay &&
    ["approved", "simulated_approved", "rejected", "cancelled"].includes(
      String(order.paymentStatus || ""),
    )
  ) {
    throw commerceError(
      "ecommerce-payment-transition-conflict",
      "El pago ya tiene un estado final incompatible con esta confirmación.",
      409,
    );
  }

  const paymentId = String(order.paymentId || "").trim();
  const paymentSnapshot = paymentId
    ? await getDocument(`payments/${paymentId}`, { env })
    : null;
  const payment = paymentSnapshot?.data || null;
  if (
    !payment ||
    paymentId !== `ecommerce_payment_${stableKey}` ||
    payment.sourceType !== "ecommerce" ||
    payment.orderId !== safeOrderId ||
    String(payment.idempotencyKey || "") !== stableKey
  ) {
    throw commerceError(
      "ecommerce-payment-invalid",
      "El pago asociado al pedido no es válido.",
      409,
    );
  }
  if (
    Number(payment.amount) !== Number(order.total) ||
    payment.currency !== "ARS"
  ) {
    throw commerceError(
      "ecommerce-payment-amount-conflict",
      "El monto del pago no coincide con el pedido.",
      409,
    );
  }

  const sandboxPayment = confirmation.paymentProvider === "payway";
  if (sandboxPayment) {
    const config = paywayConfig(env);
    const receipt = payment.gateway?.receipt;
    if (!receipt?.verified || receipt.environment !== "sandbox" || receipt.siteId !== config.siteId
        || receipt.providerId !== confirmation.reference || receipt.status !== confirmation.paymentStatus
        || receipt.amount !== paywayAmount(order.total) || receipt.currency !== "ARS"
        || receipt.paymentMethodId !== payment.gateway.paymentMethodId
        || receipt.operationId !== payment.gateway.operationId) {
      throw commerceError("payway-evidence-required", "Falta una confirmación autenticada de Payway.", 403);
    }
  }

  if (replay) {
    if (
      payment.status !== confirmation.paymentStatus ||
      payment.provider !== confirmation.paymentProvider ||
      payment.providerReference !== confirmation.reference ||
      payment.saleId !== order.saleId
    ) {
      throw commerceError(
        "ecommerce-payment-transition-conflict",
        "El pago persistido no coincide con el pedido.",
        409,
      );
    }
    return paymentResult(safeOrderId, order, { idempotent: true });
  }
  if (
    payment.status !== "pending" ||
    order.paymentStatus !== "pending" ||
    order.status !== "pending_payment"
  ) {
    throw commerceError(
      "ecommerce-payment-transition-conflict",
      "El pago o pedido no está pendiente.",
      409,
    );
  }
  const timestamp = now instanceof Date ? now : new Date(now);
  const approved = ["approved", "simulated_approved"].includes(
    confirmation.paymentStatus,
  );
  const operations = [];
  let saleId = null;
  const deferredStock = order.stockCommitMode === "deferred";

  if (approved) {
    const channel = order.channelId
      ? await loadWebChannel({ env, getDocument })
      : null;
    if (deferredStock && !channel) throw commerceError("ecommerce-channel-inactive", "El canal de la reserva ya no está disponible.", 409);
    const origin = channel
      ? await resolveChannelOrigin(
          channel,
          deferredStock ? order.pricingOrigin : { type: order.stockOriginType, id: order.stockOriginId },
          { env, getDocument, now: timestamp },
        )
      : { type: "location", id: order.locationId, name: order.locationName };
    if (channel && confirmation.simulated) {
      const profile = (await getDocument(`users/${actor.uid}`, { env }))?.data;
      if (
        profile?.active !== true ||
        !actorIsAdmin({ ...profile, role: normalizedRole(profile) })
      )
        throw commerceError(
          "ecommerce-simulation-admin-required",
          "El administrador ya no está activo o autorizado.",
          403,
        );
    }
    if (
      confirmation.simulated && channel?.authorizedUserIds?.length &&
      !channel.authorizedUserIds.includes(actor.uid)
    )
      throw commerceError(
        "ecommerce-channel-user-denied",
        "El usuario no está autorizado para confirmar operaciones del canal.",
        403,
      );
    if (
      channel &&
      (order.reservationStatus !== "active" ||
        new Date(order.reservationExpiresAt) <= timestamp)
    )
      throw commerceError(
        "ecommerce-reservation-expired",
        "La reserva venció; generá un nuevo pedido.",
        409,
      );
    const locationId = origin.id;
    if (!locationId || (!channel && locationId !== ecommerceLocationId(env))) {
      throw commerceError(
        "ecommerce-location-conflict",
        "La ubicación Ecommerce del pedido no coincide con la configuración actual.",
        409,
      );
    }
    const locationSnapshot = await getDocument(
      `${origin.type === "warehouse" ? "warehouses" : "locations"}/${locationId}`,
      { env },
    );
    if (
      !locationSnapshot ||
      locationSnapshot.data?.deleted === true ||
      locationSnapshot.data?.active === false
    ) {
      throw commerceError(
        "ecommerce-location-unavailable",
        "La ubicación Ecommerce no está disponible.",
        409,
      );
    }

    const requestedItems = normalizeCheckoutItems(order.items);
    const { productsById, stocksById, ecommerceSettingsById, settingsExist, promotionsByProductId, allocationsByProduct, physicalStocksByPath } = await loadAuthoritativeInputs({
      requestedItems,
      locationId,
      origin,
      channel,
      orderItems: order.items || [],
      stockCommitMode: order.stockCommitMode,
      orderId: safeOrderId,
      now: timestamp,
      env,
      getDocument,
      listDocuments,
    });
    const prepared = prepareAuthoritativeCheckout({
      requestedItems,
      productsById,
      stocksById,
      customer: order.customer,
      shipping: order.shipping,
      resolvedShipping: channel ? order.shipping : null,
      ecommerceSettingsById,
      promotionsByProductId,
      env,
    });
    assertCommercialSnapshotMatches(order, prepared);
    if (channel) {
      for (const item of prepared.items) {
        for (const allocation of allocationsByProduct[item.productId] || []) {
          const path = originStockPath(allocation, item.productId);
          const physical = physicalStocksByPath[path];
          const stock = physical?.snapshot?.data;
          const hold = stock?.ecommerceReservations?.[safeOrderId];
          const expected = Number(allocation.quantity);
          if (
            !hold ||
            hold.quantity !== expected ||
            new Date(hold.expiresAt) <= timestamp ||
            physical.available < expected
          )
            throw commerceError(
              "ecommerce-reservation-invalid",
              "La reserva de stock del pedido no está vigente.",
              409,
            );
        }
      }
    }

    // Same transaction as the sale. A replay returns above, before this increment.
    if (channel) for (const { productId, quantity } of prepared.items) {
      const { day, sold } = webInventory(null, ecommerceSettingsById[productId], timestamp);
      if (ecommerceSettingsById[productId].salesDay > day)
        throw commerceError("ecommerce-sale-day-changed", "Cambió el día comercial. Reintentá la conciliación.", 409);
      operations.push({
        type: settingsExist.has(productId) ? "update" : "create",
        path: "ecommerceProductSettings/" + productId,
        data: { productId, salesDay: day, soldToday: sold + quantity },
      });
    }
    saleId = `ecommerce_sale_${stableKey}`;
    const crm = await prepareCommerceCustomer({
      customer: prepared.customer,
      saleId,
      orderId: safeOrderId,
      simulated: confirmation.simulated,
      timestamp,
      getDocument,
      env,
    });
    operations.push(...crm.operations);
    const sale = {
      schemaVersion: 2,
      sourceType: "ecommerce",
      sourceChannel: "ecommerce",
      ...(sandboxPayment ? { paymentEnvironment: "sandbox", testData: true, paywayOperationId: payment.gateway.operationId } : {}),
      channelId: order.channelId || null,
      simulated: confirmation.simulated,
      billing: order.billing || null,
      stockOriginType: deferredStock ? null : origin.type,
      stockOriginId: deferredStock ? null : origin.id,
      stockOriginName: deferredStock ? null : origin.name,
      stockCommitState: deferredStock ? "pending" : "committed",
      orderId: safeOrderId,
      idempotencyKey: stableKey,
      locationId: !deferredStock && origin.type === "location" ? locationId : null,
      locationName:
        order.locationName || locationSnapshot.data?.name || "Ecommerce",
      sellerId: null,
      sellerName: "Ecommerce",
      customerId: crm.customerId,
      customerPhoneNormalized: crm.customerPhoneNormalized,
      crmLinkStatus: crm.crmLinkStatus,
      customerNameSnapshot: prepared.customer.fullName,
      customerPhoneSnapshot: prepared.customer.phone,
      customerEmailSnapshot: prepared.customer.email,
      items: prepared.items.map((item) => ({
        productId: item.productId,
        name: item.name,
        abbreviation: item.abbreviation,
        qty: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
        arcaVatRate: item.arcaVatRate,
        promotionName: item.promotionName || null,
        ...(!deferredStock ? { stockAllocations: allocationsByProduct[item.productId] || [] } : {}),
      })),
      discounts: [],
      discountTotal: 0,
      subtotal: prepared.subtotal,
      shippingAmount: prepared.shippingAmount,
      shippingVatRate: prepared.shipping.arcaVatRate ?? null,
      totalBeforeDiscounts: prepared.subtotal,
      totalItems: prepared.items.reduce((sum, item) => sum + item.quantity, 0),
      total: prepared.total,
      paymentMethod: confirmation.paymentProvider,
      paymentMethodLabel: confirmation.simulated
        ? "Simulación local"
        : "Payway",
      payments: [
        {
          method: confirmation.paymentProvider,
          amount: prepared.total,
          reference: confirmation.reference,
        },
      ],
      paymentProvider: confirmation.paymentProvider,
      paymentReference: confirmation.reference,
      paymentStatus: confirmation.paymentStatus,
      invoiceStatus: "pending",
      status: "active",
      saleCode: saleCodeFor(stableKey),
      deliveryMethod: prepared.shipping.method,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    let fulfillment = null;
    if (channel) {
      fulfillment = await preparePaidEcommerceFulfillment({
        transaction: { getDocument, listDocuments },
        order: { ...order, id: safeOrderId, ...(sandboxPayment ? { paymentEnvironment: "sandbox", testData: true } : {}) },
        sale,
        saleId,
        origin,
        actor: actor.uid,
        env,
        now: timestamp,
      });
      Object.assign(sale, {
        shipmentId: fulfillment.shipmentId,
        fulfillmentId: fulfillment.shipmentId,
      });
      Object.assign(order, {
        shipmentId: fulfillment.shipmentId,
        fulfillmentId: fulfillment.shipmentId,
        pickupCode: fulfillment.pickupCode,
      });
      operations.push(...fulfillment.operations);
    }
    operations.push({ type: "create", path: `sales/${saleId}`, data: sale });

    for (const item of prepared.items) {
      for (const allocation of allocationsByProduct[item.productId] || []) {
        const path = originStockPath(allocation, item.productId);
        const snapshot = physicalStocksByPath[path]?.snapshot;
        const stock = snapshot?.data;
        if (!stock || stock.active === false || stock.deleted === true || stock.productDeleted === true)
          throw commerceError("ecommerce-stock-inactive", `${item.name}: el stock de ${allocation.name || allocation.id} dejó de estar disponible.`, 409);
        if (deferredStock) {
          // A paid unit stays reserved until shipping consumes it at the chosen origin.
          // Keep a finite Firestore timestamp so existing physical stock guards apply.
          const hold = {
            quantity: allocation.quantity, paid: true,
            expiresAt: new Date("9999-12-31T23:59:59.000Z"),
          };
          operations.push({
            type: "update", path,
            currentUpdateTime: snapshot.updateTime || null,
            data: { ...reservationPatch(stock, safeOrderId, hold, timestamp), updatedAt: timestamp },
          });
          continue;
        }
        const newStock = Number(stock.currentStock) - Number(allocation.quantity);
        const movementId = ecommerceMovementId(stableKey, item.productId, allocation);
        if (fulfillment) {
          const shipment = fulfillment.operations.find((operation) => operation.path === `shipments/${fulfillment.shipmentId}`);
          shipment.data.stockMovementIds.push(movementId);
        }
        operations.push({
          type: "update",
          path,
          data: {
            currentStock: newStock,
            ...(channel
              ? reservationPatch(stock, safeOrderId, null, timestamp)
              : {}),
            lastSaleId: saleId,
            lastMovementId: movementId,
            updatedAt: timestamp,
          },
          currentUpdateTime: snapshot.updateTime || null,
        });
        operations.push({
          type: "create",
          path: `stockMovements/${movementId}`,
          data: {
            sourceType: "ecommerce",
            ...(sandboxPayment ? { paymentEnvironment: "sandbox", testData: true } : {}),
            orderId: safeOrderId,
            saleId,
            inventoryType: allocation.type,
            inventoryId: allocation.id,
            ...(allocation.type === "warehouse"
              ? { warehouseId: allocation.id, warehouseName: allocation.name }
              : { locationId: allocation.id, locationName: allocation.name }),
            simulated: confirmation.simulated,
            productId: item.productId,
            productName: item.name,
            type: "sale",
            qty: -Number(allocation.quantity),
            previousStock: Number(stock.currentStock),
            newStock,
            reason: `Venta Ecommerce ${sale.saleCode}`,
            userId: confirmation.simulated
              ? actor.uid || "ecommerce-admin-simulation"
              : "ecommerce-payment-backend",
            userName: confirmation.simulated
              ? actor.name || "Administrador"
              : "Ecommerce",
            createdAt: timestamp,
          },
        });
      }
    }
  }

  if (!approved && sandboxPayment && ["rejected", "cancelled"].includes(confirmation.paymentStatus)) {
    const paths = new Set();
    for (const item of order.items || []) for (const allocation of orderReservationAllocations(order, item)) paths.add(originStockPath(allocation, item.productId));
    for (const path of paths) {
      const snapshot = await getDocument(path, { env });
      if (snapshot) operations.push({ type: "update", path, data: reservationPatch(snapshot.data, safeOrderId, null, timestamp), currentUpdateTime: snapshot.updateTime || null });
    }
  }
  if (approved)
    operations.push({
      type: "create",
      path: `auditLogs/web_payment_${stableKey}`,
      data: {
        moduleId: "ecommerce",
        action: sandboxPayment ? "payment.payway_sandbox_approved" : "payment.simulated_approved",
        entityId: safeOrderId,
        entityType: "order",
        userId: actor.uid || "backend",
        simulated: confirmation.simulated,
        description: deferredStock
          ? "Venta y envío registrados con stock reservado hasta confirmar origen"
          : "Venta, stock y logística registrados en una transacción",
        createdAt: timestamp,
      },
    });
  const nextOrderStatus = approved
    ? "confirmed"
    : confirmation.paymentStatus === "rejected"
      ? "payment_rejected"
      : confirmation.paymentStatus === "cancelled"
        ? "payment_cancelled"
        : "pending_payment";
  operations.unshift({
    type: "update",
    path: `payments/${paymentId}`,
    data: {
      provider: confirmation.paymentProvider,
      providerStatus: confirmation.providerStatus,
      providerReference: confirmation.reference,
      status: confirmation.paymentStatus,
      saleId,
      confirmedAt: approved ? timestamp : null,
      updatedAt: timestamp,
    },
    currentUpdateTime: paymentSnapshot.updateTime || null,
  });
  operations.unshift({
    type: "update",
    path: `orders/${safeOrderId}`,
    data: {
      status: nextOrderStatus,
      paymentProvider: confirmation.paymentProvider,
      paymentStatus: confirmation.paymentStatus,
      paymentReference: confirmation.reference,
      ...(sandboxPayment ? { paymentEnvironment: "sandbox", testData: true } : {}),
      saleId,
      invoiceStatus: approved
        ? "pending"
        : order.invoiceStatus || "not_requested",
      ...(!approved && sandboxPayment ? { reservationStatus: "released" } : {}),
      ...(order.channelId && approved
        ? {
            reservationStatus: deferredStock ? "awaiting_origin" : "consumed",
            ...(deferredStock ? { reservationExpiresAt: null, stockCommitState: "pending" } : {}),
            shipmentId: order.shipmentId,
            fulfillmentId: order.fulfillmentId,
            pickupCode: order.pickupCode,
            simulated: confirmation.simulated,
          }
        : {}),
      updatedAt: timestamp,
    },
    currentUpdateTime: orderSnapshot.updateTime || null,
  });

  try {
    await commitDocuments(operations, { env });
  } catch (error) {
    if (error?.retryable) throw error;
    if (
      [
        "firebase-admin-already-exists",
        "firebase-admin-precondition-failed",
      ].includes(error?.code)
    ) {
      const raced = await getDocument(`orders/${safeOrderId}`, { env });
      if (raced?.data && sameFinalPayment(raced.data, confirmation)) {
        return paymentResult(safeOrderId, raced.data, { idempotent: true });
      }
      throw commerceError(
        "ecommerce-idempotency-conflict",
        "La operación cambió mientras se confirmaba el pago. No se duplicó la venta.",
        409,
      );
    }
    throw error;
  }

  return paymentResult(safeOrderId, {
    ...order,
    status: nextOrderStatus,
    paymentProvider: confirmation.paymentProvider,
    paymentStatus: confirmation.paymentStatus,
    paymentReference: confirmation.reference,
    saleId,
    invoiceStatus: approved
      ? "pending"
      : order.invoiceStatus || "not_requested",
    updatedAt: timestamp,
  });
}
