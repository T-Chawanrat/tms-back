import { createDriverDocumentReturn } from "../../services/driver/document-return.js";

export function prepareDocumentReturns({ documentReturns, bills, products }) {
    const requested = new Map();
    for (const item of documentReturns) {
      if (
        !item ||
        typeof item.receive_code !== "string" ||
        typeof item.serial_id !== "string" ||
        typeof item.serial_no !== "string" ||
        requested.has(item.receive_code)
      ) {
        const error = new Error("ข้อมูล SN สำหรับเอกสารรับกลับไม่ถูกต้อง");
        error.status = 400;
        throw error;
      }
      requested.set(item.receive_code, item);
    }
    const selectedDocumentProducts = [];
    for (const bill of bills) {
      const choice = requested.get(bill.receive_code);
      if (bill.is_document_return === "Y" && !bill.document_return_created) {
        const eligible = products.filter((product) =>
          product.receive_code === bill.receive_code &&
          ((bill.source_type !== "IMPORT" && bill.document_serial_id == null) ||
            (bill.document_serial_id != null && String(product.serial_id) === String(bill.document_serial_id)))
        );
        if (!eligible.length && !choice) continue;
        const selectedProduct = eligible.find(
          (product) =>
            String(product.serial_id) === choice?.serial_id && product.serial_no === choice?.serial_no,
        );
        if (!selectedProduct) {
          const error = new Error(`กรุณาเลือก SN ที่ส่งสำเร็จสำหรับเอกสารรับกลับของ ${bill.receive_code}`);
          error.status = 400;
          throw error;
        }
        selectedDocumentProducts.push(selectedProduct);
      } else if (choice) {
        const error = new Error("ไม่สามารถสร้างเอกสารรับกลับจากบิลที่เลือก");
        error.status = 409;
        throw error;
      }
      requested.delete(bill.receive_code);
    }
    if (requested.size) {
      const error = new Error("ไม่พบบิลเอกสารรับกลับในรายการส่ง");
      error.status = 400;
      throw error;
    }
    return selectedDocumentProducts;
}

export async function createDocumentReturns({ connection, products, driverId, warehouseId, now }) {
  const results = [];
  for (const product of products) {
    results.push(await createDriverDocumentReturn({ connection, product, driverId, warehouseId, now }));
  }
  return results;
}
