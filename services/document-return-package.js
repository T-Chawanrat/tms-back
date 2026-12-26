const returnCode = (customerId) => `RT-${customerId}`;

export async function findDocumentReturnPackage(connection, customerId) {
  const code = returnCode(customerId);
  const [packages] = await connection.query(
    `SELECT package_id, package_name
     FROM mm_packages
     WHERE customer_id = ? AND package_code = ?
       AND is_document_return = 'Y' AND is_deleted = 'N'`,
    [customerId, code],
  );
  const invalidPackage = (reason) =>
    Object.assign(new Error(`สร้าง DR ไม่ได้ เนื่องจาก${reason} (${code}) กรุณาแจ้งผู้ดูแลระบบ`), { status: 409 });
  if (!packages.length) throw invalidPackage("ไม่พบแพ็กเกจเอกสารส่งกลับ");
  if (packages.length > 1) throw invalidPackage("พบรหัสแพ็กเกจซ้ำ");
  return packages[0];
}

export async function createDocumentReturnPackage(connection, customerId, customerType, userId) {
  await connection.query("INSERT INTO mm_packages SET ?", {
    is_deleted: "N",
    is_actived: "Y",
    is_document_return: "Y",
    create_user_id: userId,
    customer_id: customerId,
    package_code: returnCode(customerId),
    package_name: "เอกสารส่งกลับ",
    type: customerType,
    pay_commission: "N",
    create_date: new Date(),
  });
}
