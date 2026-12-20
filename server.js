import adminDriverReturnRoutes from "./routes/admin/driver.return-warehouse.routes.js";
import fs from "fs";
import https from "https";
import http from "http";
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import morgan from "morgan";
// Admin routes
import announcementRoutes from "./routes/admin/announcement.route.js";
import authRoute from "./routes/admin/auth.routes.js";
import contractorRoutes from "./routes/admin/contractor.routes.js";
import dcReceiveRoutes from "./routes/admin/dc.receive.routes.js";
import pickupReceiveRoutes from "./routes/admin/pickup.receive.routes.js";
import combinedReceiveRoutes from "./routes/admin/combined.receive.routes.js";
import deliveryCloseMediaRoutes from "./routes/admin/delivery.close.media.route.js";
import deliveryCloseRoutes from "./routes/admin/delivery.close.route.js";
import filterRoute from "./routes/admin/filter.routes.js";
import issueRoutes from "./routes/admin/issue.route.js";
import labelRoute from "./routes/admin/label.route.js";
import logRoutes from "./routes/admin/log.route.js";
import manageHolidayRoutes from "./routes/admin/manage.holiday.routes.js";
import manageRoutes from "./routes/admin/manage.route.js";
import moveDcRoutes from "./routes/admin/move.dc.route.js";
import moveUnloadRoutes from "./routes/admin/move.unload.routes.js";
import moveDtRoutes from "./routes/admin/move.dt.routes.js";
import moveTkRoutes from "./routes/admin/move.tk.routes.js";
import oilPriceRoutes from "./routes/admin/oil-price.route.js";
import pendingReportRoutes from "./routes/admin/pending.report.route.js";
import parcelTrackingRoutes from "./routes/admin/parcel-tracking.route.js";
import productTruckRoutes from "./routes/admin/product.truck.route.js";
import productWarehouseRoutes from "./routes/admin/product.warehouse.routes.js";
import receiveImportRoutes from "./routes/admin/receive.import.routes.js";
import createReceiveRoute from "./routes/admin/receive.create.routes.js";
import receivePickupRoute from "./routes/admin/receive.pickup.route.js";
import receiveReportRoute from "./routes/admin/receive.report.route.js";
import receiveRoute from "./routes/admin/receive.route.js";
import truckDeliveryRoutes from "./routes/admin/truck.delivery.route.js";
import truckLoadRoutes from "./routes/admin/truck.route.js";
import truckPickupRoutes from "./routes/admin/truck.pickup.route.js";
import warehouseReceiveRoutes from "./routes/admin/warehouse.receive.routes.js";

// Customer routes
import customerAnnouncementRoute from "./routes/customer/announcement.route.js";
import customerAuthRoute from "./routes/customer/auth.routes.js";
import customerFilterRoute from "./routes/customer/filter.routes.js";
import customerLabelRoute from "./routes/customer/label.route.js";
import customerRecipientRoute from "./routes/customer/manage.recipient.route.js";
import customerShipperRoute from "./routes/customer/manage.shipper.route.js";
import customerOilPriceRoute from "./routes/customer/oil-price.route.js";
import customerCreateReceiveRoute from "./routes/customer/receive.create.routes.js";
import customerReceiveImportRoute from "./routes/customer/receive.import.routes.js";
import customerReceiveReportRoute from "./routes/customer/receive.report.route.js";
import customerReceiveRoute from "./routes/customer/receive.route.js";

// Driver routes
import driverAuthRoute from "./routes/driver/driver.auth.route.js";
import driverDeliveriesRoutes from "./routes/driver/driver.deliveries.route.js";
import driverDeliveryIssueRoutes from "./routes/driver/driver.delivery.issue.route.js";
import driverDeliveryTruckRoutes from "./routes/driver/driver.delivery.truck.route.js";
import driverMileageRoutes from "./routes/driver/driver.mileage.route.js";
import driverPickupRoutes from "./routes/driver/driver.pickup.route.js";
import driverReturnWarehouseRoutes from "./routes/driver/driver.return-warehouse.route.js";
import driverReturnTruckRoutes from "./routes/driver/driver.return-truck.route.js";
import driverTruckRoutes from "./routes/driver/driver.truck.route.js";
import { error } from "./middlewares/error.js";
import { initializeSocketServer } from "./services/realtime/socket.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(
  morgan("dev", {
    skip: (req, res) => {
      return req.url.startsWith("/uploads");
    },
  }),
);
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
app.use("/labels", express.static(path.join(__dirname, "labels")));

// Admin routes
app.use("/", filterRoute);
app.use("/", authRoute);
app.use("/manage", manageRoutes);
app.use("/receives", receiveRoute);
app.use("/create", createReceiveRoute);
app.use("/create", receiveImportRoutes);
app.use("/pickup", receivePickupRoute);
app.use("/holidays", manageHolidayRoutes);
app.use("/receive-report", receiveReportRoute);
app.use("/parcel-tracking", parcelTrackingRoutes);
app.use("/labels", labelRoute);
app.use("/warehouse-receives", warehouseReceiveRoutes);
app.use("/product-warehouses", productWarehouseRoutes);
app.use("/product-trucks", productTruckRoutes);
app.use("/truck-loads", truckLoadRoutes);
app.use("/delivery-trucks", truckDeliveryRoutes);
app.use("/pickup-trucks", truckPickupRoutes);
app.use("/delivery-closes", deliveryCloseRoutes);
app.use("/delivery-close-media", deliveryCloseMediaRoutes);
app.use("/delivery-reports", pendingReportRoutes);
app.use("/delivery-issues", issueRoutes);
app.use("/driver-warehouse-returns", adminDriverReturnRoutes);
app.use("/dc-receives", dcReceiveRoutes);
app.use("/pickup-receives", pickupReceiveRoutes);
app.use("/combined-receives", combinedReceiveRoutes);
app.use("/move-tk", moveTkRoutes);
app.use("/move-dt", moveDtRoutes);
app.use("/move-dc", moveDcRoutes);
app.use("/move-unload", moveUnloadRoutes);
app.use("/contractors", contractorRoutes);
app.use("/oil-prices", oilPriceRoutes);
app.use("/announcements", announcementRoutes);
app.use("/logs", logRoutes);

// Customer routes
app.use("/customer", customerFilterRoute);
app.use("/customer", customerAuthRoute);
app.use("/customer/manage/recipients", customerRecipientRoute);
app.use("/customer/manage/shippers", customerShipperRoute);
app.use("/customer/receives", customerReceiveRoute);
app.use("/customer/create", customerCreateReceiveRoute);
app.use("/customer/create", customerReceiveImportRoute);
app.use("/customer/receive-report", customerReceiveReportRoute);
app.use("/customer/labels", customerLabelRoute);
app.use("/customer/oil-prices", customerOilPriceRoute);
app.use("/customer/announcements", customerAnnouncementRoute);

// Driver routes
app.use("/driver/trucks", driverTruckRoutes);
app.use("/driver/delivery-trucks", driverDeliveryTruckRoutes);
app.use("/driver/deliveries", driverDeliveriesRoutes);
app.use("/driver/mileage", driverMileageRoutes);
app.use("/driver/pickups", driverPickupRoutes);
app.use("/driver/delivery-issues", driverDeliveryIssueRoutes);
app.use("/driver/returns", driverReturnWarehouseRoutes);
app.use("/driver/returns", driverReturnTruckRoutes);
app.use("/driver", driverAuthRoute);

app.use(error);

const PORT = process.env.PORT || 8001;
const httpServer = http.createServer(app);
initializeSocketServer(httpServer);
httpServer.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});
