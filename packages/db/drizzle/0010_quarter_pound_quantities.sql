ALTER TABLE "inventory"
  ALTER COLUMN "quantity" SET DATA TYPE numeric(12, 2),
  ALTER COLUMN "reserved_quantity" SET DATA TYPE numeric(12, 2),
  ADD CONSTRAINT "inventory_quantity_step" CHECK (
    "quantity" % 0.25 = 0 AND "reserved_quantity" % 0.25 = 0
  );--> statement-breakpoint
ALTER TABLE "order_items"
  ALTER COLUMN "quantity" SET DATA TYPE numeric(12, 2),
  ALTER COLUMN "fulfilled_quantity" SET DATA TYPE numeric(12, 2),
  ADD CONSTRAINT "order_item_quantity_step" CHECK (
    "quantity" % (CASE WHEN "unit" = 'lb' THEN 0.25 ELSE 1 END) = 0
    AND coalesce("fulfilled_quantity", 0) % (CASE WHEN "unit" = 'lb' THEN 0.25 ELSE 1 END) = 0
  );--> statement-breakpoint
ALTER TABLE "purchases"
  ALTER COLUMN "quantity" SET DATA TYPE numeric(12, 2),
  ADD CONSTRAINT "purchase_quantity_step" CHECK ("quantity" % 0.25 = 0);--> statement-breakpoint
ALTER TABLE "schedule_inventory"
  ALTER COLUMN "quantity" SET DATA TYPE numeric(12, 2),
  ADD CONSTRAINT "schedule_inventory_quantity_step" CHECK ("quantity" % 0.25 = 0);
