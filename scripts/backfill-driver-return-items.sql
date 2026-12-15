-- Run manually after reviewing. Copies only currently active failed deliveries
-- on an in-transit driver's truck; existing pending entries are left alone.
INSERT INTO tm_driver_return_items
    (serial_id, serial_no, driver_id, return_type, return_status, created_at)
SELECT DISTINCT
    p.serial_id,
    p.serial_no,
    t.user_truck_id,
    'FAILED_DELIVERY',
    'PENDING',
    COALESCE(
        (SELECT MAX(l.created_date)
         FROM logs_product_trucks l
         WHERE l.product_truck_id = p.id
           AND l.serial_id = p.serial_id
           AND l.serial_no = p.serial_no
           AND l.event_type = 'DELIVERY_FAILED'),
        CURRENT_TIMESTAMP
    )
FROM tm_product_trucks p
JOIN tm_trucks t ON t.id = p.truck_load_id
JOIN tm_product_actived a ON a.serial_id = p.serial_id AND a.serial_no = p.serial_no
WHERE p.status = 'IN_TRANSIT'
  AND t.status = 'DC_TRUCK'
  AND t.is_close = 'Y'
  AND t.is_go = 'Y'
  AND COALESCE(t.is_deleted, 'N') = 'N'
  AND t.user_truck_id IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM logs_product_trucks l
      WHERE l.product_truck_id = p.id
        AND l.serial_id = p.serial_id
        AND l.serial_no = p.serial_no
        AND l.event_type = 'DELIVERY_FAILED'
  )
  AND NOT EXISTS (
      SELECT 1 FROM tm_driver_return_items pending
      WHERE pending.serial_id = p.serial_id
        AND pending.return_status = 'PENDING'
  );
