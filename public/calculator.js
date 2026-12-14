export function parseDecimal(value) {
  const cleaned = value.trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  const number = Number(cleaned);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export function calculateBatch(mass, ingredients) {
  const amounts = ingredients.map(({ name, gramsPerKg }) => ({
    name,
    gramsPerKg,
    grams: gramsPerKg * mass,
  }));
  const totalKg = amounts.reduce((total, { grams }) => total + grams / 1000, mass);
  return Number.isFinite(totalKg) ? { amounts, totalKg } : null;
}

const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 9 });
const smallNumberFormat = new Intl.NumberFormat('ru-RU', {
  notation: 'scientific',
  maximumSignificantDigits: 4,
});

export function formatNumber(value) {
  return (value > 0 && value < 1e-9 ? smallNumberFormat : numberFormat).format(value);
}
