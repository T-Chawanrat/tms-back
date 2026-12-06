export const logPickupEvent = (connection, { truckLoadId, warehouseId, eventType, actorId, note = null, now = new Date() }) =>
  connection.query(
    `INSERT INTO logs_pickup
       (pickup_job_id, truck_load_id, driver_id, warehouse_id, event_type, note, created_by, created_at)
     SELECT job.id, job.truck_load_id, job.driver_id, ?, ?, ?, ?, ?
     FROM tm_pickup_jobs job
     WHERE job.truck_load_id = ?`,
    [warehouseId, eventType, note, actorId, now, truckLoadId],
  );
