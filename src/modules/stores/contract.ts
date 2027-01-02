import { z } from "zod";
import { id, address, timestamps } from "../../platform/http";
import { describe } from "../../platform/contract";
import { staffRoles, storeStates } from "./models";
import { productSchema } from "../catalog/routes";
import { kinds } from "../inventory/models";
import { order, shipment, request } from "../users/contract";

const record = z.object({ id, ...timestamps });
const store = record.extend({
  owner: id,
  name: z.string(),
  slug: z.string(),
  status: z.enum(storeStates),
  shippingFee: z.int(),
});
const scoped = record.extend({ store: id });
const member = scoped.extend({ user: id, role: z.enum(staffRoles) });
const coupon = scoped.extend({
  code: z.string(),
  discountBps: z.int(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
});
const warehouse = scoped.extend({ name: z.string(), ...address });
const stock = scoped.extend({ warehouse: id, variant: id });
const balance = stock.extend({
  available: z.int(),
  reserved: z.int(),
  inspection: z.int(),
  threshold: z.int(),
});
const movement = stock.extend({
  operation: z.string(),
  actor: id.optional(),
  kind: z.enum(kinds),
  reason: z.string(),
  availableDelta: z.int(),
  reservedDelta: z.int(),
  inspectionDelta: z.int(),
});
const product = productSchema.omit({ variants: true });
const variant = productSchema.shape.variants.element.omit({ inStock: true });
const storeOrder = order.extend({
  lines: z.array(order.shape.lines.element.extend({ warehouse: id })),
});

export function describePanel() {
  function panel(
    method: string,
    path: string,
    name: string,
    status: number,
    data?: z.ZodType,
  ) {
    describe(method, path, name, status, data, "panel");
  }
  const base = "/stores/{storeId}";
  const products = base + "/products";
  const variants = products + "/{id}/variants";
  const images = products + "/{id}/images";
  const inventory = base + "/inventory";
  const orders = base + "/orders";
  panel(
    "get",
    "/users/me/stores",
    "myStores",
    200,
    z.array(store.extend({ role: z.enum(["OWNER", ...staffRoles]) })),
  );
  panel("post", "/stores", "createStore", 201, store);
  panel("patch", base, "editStore", 200, store);
  panel("delete", base, "deleteStore", 204);
  panel(
    "get",
    base + "/dashboard",
    "dashboard",
    200,
    z.object({ orders: z.int(), netSales: z.int(), lowStockCount: z.int() }),
  );
  panel("get", base + "/staff", "members", 200, z.array(member));
  panel("post", base + "/staff", "addMember", 201, member);
  panel("patch", base + "/staff/{userId}", "editMember", 200, member);
  panel("delete", base + "/staff/{userId}", "removeMember", 204);
  panel("get", products, "storeProducts", 200, z.array(productSchema));
  panel("post", products, "createProduct", 201, product);
  panel("patch", products + "/{id}", "editProduct", 200, product);
  panel("delete", products + "/{id}", "archiveProduct", 204);
  panel("post", variants, "addVariant", 201, variant);
  panel("patch", variants + "/{variantId}", "editVariant", 200, variant);
  panel("delete", variants + "/{variantId}", "archiveVariant", 204);
  panel(
    "post",
    images + "/upload",
    "uploadImage",
    201,
    product.shape.images.element,
  );
  panel("delete", images + "/{imageId}", "deleteImage", 204);
  panel("get", base + "/warehouses", "warehouses", 200, z.array(warehouse));
  panel("post", base + "/warehouses", "addWarehouse", 201, warehouse);
  panel("patch", base + "/warehouses/{id}", "editWarehouse", 200, warehouse);
  panel("delete", base + "/warehouses/{id}", "deleteWarehouse", 204);
  const balances = z.array(
    balance.extend({
      warehouseName: z.string().optional(),
      variantName: z.string().optional(),
    }),
  );
  panel("get", inventory, "balances", 200, balances);
  panel("get", inventory + "/low-stock", "lowStock", 200, balances);
  panel("patch", inventory + "/{variantId}", "setThreshold", 200, balance);
  panel("post", inventory + "/adjustments", "adjustStock", 201, movement);
  panel(
    "post",
    inventory + "/transfers",
    "transferStock",
    201,
    z.array(movement),
  );
  panel("get", inventory + "/movements", "movements", 200, z.array(movement));
  panel("get", base + "/coupons", "coupons", 200, z.array(coupon));
  panel("post", base + "/coupons", "addCoupon", 201, coupon);
  panel("patch", base + "/coupons/{id}", "editCoupon", 200, coupon);
  panel("delete", base + "/coupons/{id}", "deleteCoupon", 204);
  panel("get", orders, "storeOrders", 200, z.array(storeOrder));
  panel(
    "get",
    orders + "/{id}",
    "storeOrder",
    200,
    storeOrder.extend({ shipment: shipment.nullable() }),
  );
  panel("patch", orders + "/{id}/status", "packOrder", 200, storeOrder);
  panel("post", orders + "/{id}/shipments", "dispatchOrder", 201, shipment);
  panel("patch", base + "/shipments/{id}", "editShipment", 200, shipment);
  panel(
    "get",
    base + "/returns",
    "storeReturns",
    200,
    z.array(
      request.extend({
        refundStatus: z.enum(["NOT_REQUESTED", "PENDING", "SETTLED", "FAILED"]),
      }),
    ),
  );
  panel("patch", base + "/returns/{id}", "editReturn", 200, request);
  panel(
    "post",
    base + "/returns/{id}/refund",
    "refund",
    202,
    z.object({ operationId: id, refundId: id, status: z.literal("PENDING") }),
  );
}
