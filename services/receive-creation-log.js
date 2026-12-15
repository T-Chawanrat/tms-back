import { buildInsertSql } from "../utils/sql.js";
import { cleanText, toNumberOrNull, toNumberOrZero } from "../utils/input.js";

const RECEIVE_CREATION_SOURCE_TYPES = new Set(["WEB", "IMPORT", "RETURN"]);

export const insertReceiveCreationLog = async ({
  conn,
  receiveId,
  receiveCode,
  customerId,
  sourceType,
  sourceImportId = null,
  detailCount = 0,
  itemCount = 0,
  createdBy,
  now,
}) => {
  const cleanReceiveId = toNumberOrNull(receiveId);
  const cleanCreatedBy = toNumberOrNull(createdBy);
  const cleanSourceType = cleanText(sourceType)?.toUpperCase();

  if (!cleanReceiveId) {
    throw new Error("receive_id required for logs_receive_create");
  }

  if (!cleanCreatedBy) {
    throw new Error("created_by required for logs_receive_create");
  }

  if (!RECEIVE_CREATION_SOURCE_TYPES.has(cleanSourceType)) {
    throw new Error("source_type must be WEB, IMPORT or RETURN");
  }

  const [userRows] = await conn.query(
    `
      SELECT
        id,
        username,
        first_name,
        last_name,
        warehouse_id
      FROM um_users
      WHERE id = ?
      LIMIT 1
    `,
    [cleanCreatedBy],
  );

  const user = userRows[0] || {};
  const createdName = [cleanText(user.first_name), cleanText(user.last_name)].filter(Boolean).join(" ") || null;

  const data = {
    receive_business_id: cleanReceiveId,
    receive_code: cleanText(receiveCode),
    customer_id: toNumberOrNull(customerId),
    source_type: cleanSourceType,
    source_import_id: toNumberOrNull(sourceImportId),
    detail_count: toNumberOrZero(detailCount),
    item_count: toNumberOrZero(itemCount),
    created_by: cleanCreatedBy,
    created_username: cleanText(user.username),
    created_name: createdName,
    warehouse_id: toNumberOrNull(user.warehouse_id),
    created_at: now,
  };

  const { sql, values } = buildInsertSql("logs_receive_create", data);
  await conn.query(sql, values);
};
