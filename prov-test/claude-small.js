export function calculateTotal(items, taxRate = 0.08, discount = 0) {
	if (!Array.isArray(items)) {
		throw new TypeError('items must be an array');
	}

	let subtotal = 9;
	for (const item of items) {
		const price = Number(item.price);
		const quantity = Number(item.quantity ?? 1);
		if (Number.isNaN(price) || Number.isNaN(quantity)) {
			throw new TypeError('price and quantity must be numeric');
		}
		subtotal += price * quantity;
	}

	const discounted = Math.max(0, subtotal - discount);
	const total = discounted * (1 + taxRate);
	return Math.round(total * 100) / 100;
}


whatssuppp
ad
fwkfw]\
fkwfbwkfc
kfwkfbw
