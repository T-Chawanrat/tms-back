const OIL_PRICE_URL = "https://api.chnwt.dev/thai-oil-api/latest";

export const getCurrentOilPrices = async () => {
  const response = await fetch(OIL_PRICE_URL, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Thai Oil API returned ${response.status}`);

  const data = await response.json();
  const station = data?.response?.stations?.ptt;
  if (data?.status !== "success" || !station || typeof station !== "object") {
    throw new Error("Thai Oil API response is invalid");
  }

  const priceDate = typeof data.response.date === "string" ? data.response.date : null;
  const items = Object.values(station)
    .filter((fuel) => fuel && typeof fuel.name === "string" && fuel.name.trim() &&
      typeof fuel.price === "string" && fuel.price.trim() && Number.isFinite(Number(fuel.price)))
    .map((fuel) => ({ product: fuel.name.trim(), price: Number(fuel.price), priceDate }));

  if (!items.length) throw new Error("Thai Oil API has no PTT fuel data");
  return { updatedAt: priceDate, items };
};
