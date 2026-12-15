"use strict";
/**
 * Indian PIN code → state (15 Dec 2026), for the delivery address in GeM bid documents.
 *
 * Only prefixes that lie wholly in one state are listed: where a postal range is shared by two states
 * (Chandigarh / Mohali 160, Uttar Pradesh / Uttarakhand 244–247 and 262–263, Bihar / Jharkhand 813,
 * Gujarat / Daman / Dadra 396, Tamil Nadu / Puducherry 605 and 609), the state is left empty — never guessed.
 * A state named in the address itself always wins (stateFromAddress).
 */
const STATES = [
    'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
    'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
    'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
    'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
    'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];

// Longest prefix first: 5-, 3-, then 2-digit
const PREFIX = {
    // 5 digits
    68255: 'Lakshadweep', 67331: null /* Mahe (Puducherry) */, 53346: null /* Yanam (Puducherry) */,
    // 3 digits
    160: null, 194: 'Ladakh', 248: 'Uttarakhand', 249: 'Uttarakhand',
    241: 'Uttar Pradesh', 242: 'Uttar Pradesh', 243: 'Uttar Pradesh', 250: 'Uttar Pradesh', 251: 'Uttar Pradesh', 261: 'Uttar Pradesh',
    244: null, 245: null, 246: null, 247: null, 262: null, 263: null,
    396: null, 403: 'Goa', 605: null, 609: null, 737: 'Sikkim', 744: 'Andaman and Nicobar Islands',
    790: 'Arunachal Pradesh', 791: 'Arunachal Pradesh', 792: 'Arunachal Pradesh', 793: 'Meghalaya', 794: 'Meghalaya',
    795: 'Manipur', 796: 'Mizoram', 797: 'Nagaland', 798: 'Nagaland', 799: 'Tripura',
    813: null, 814: 'Jharkhand', 815: 'Jharkhand', 816: 'Jharkhand', 821: 'Bihar', 822: 'Jharkhand', 823: 'Bihar', 824: 'Bihar',
    // 2 digits
    11: 'Delhi', 12: 'Haryana', 13: 'Haryana', 14: 'Punjab', 15: 'Punjab', 17: 'Himachal Pradesh', 18: 'Jammu and Kashmir', 19: 'Jammu and Kashmir',
    20: 'Uttar Pradesh', 21: 'Uttar Pradesh', 22: 'Uttar Pradesh', 23: 'Uttar Pradesh', 27: 'Uttar Pradesh', 28: 'Uttar Pradesh',
    30: 'Rajasthan', 31: 'Rajasthan', 32: 'Rajasthan', 33: 'Rajasthan', 34: 'Rajasthan',
    36: 'Gujarat', 37: 'Gujarat', 38: 'Gujarat', 39: 'Gujarat',
    40: 'Maharashtra', 41: 'Maharashtra', 42: 'Maharashtra', 43: 'Maharashtra', 44: 'Maharashtra',
    45: 'Madhya Pradesh', 46: 'Madhya Pradesh', 47: 'Madhya Pradesh', 48: 'Madhya Pradesh', 49: 'Chhattisgarh',
    50: 'Telangana', 51: 'Andhra Pradesh', 52: 'Andhra Pradesh', 53: 'Andhra Pradesh',
    56: 'Karnataka', 57: 'Karnataka', 58: 'Karnataka', 59: 'Karnataka',
    60: 'Tamil Nadu', 61: 'Tamil Nadu', 62: 'Tamil Nadu', 63: 'Tamil Nadu', 64: 'Tamil Nadu',
    67: 'Kerala', 68: 'Kerala', 69: 'Kerala',
    70: 'West Bengal', 71: 'West Bengal', 72: 'West Bengal', 73: 'West Bengal', 74: 'West Bengal',
    75: 'Odisha', 76: 'Odisha', 77: 'Odisha', 78: 'Assam',
    80: 'Bihar', 81: 'Bihar', 84: 'Bihar', 85: 'Bihar', // (800–812, 841–855; 813–816 / 822 / 825–835 below)
    83: 'Jharkhand',
};
// 810–812 Bihar; 825–829 Jharkhand (82x is mixed: listed by 3 digits above and here)
for (const p of [810, 811, 812]) PREFIX[p] = 'Bihar';
for (const p of [825, 826, 827, 828, 829]) PREFIX[p] = 'Jharkhand';
PREFIX[820] = null;

/** "494553" → "Chhattisgarh"; null when the prefix is shared or unknown */
function stateFromPin(pin) {
    const p = String(pin || '').trim();
    if (!/^[1-9]\d{5}$/.test(p)) return null;
    for (const len of [5, 3, 2]) {
        const k = Number(p.slice(0, len));
        if (Object.prototype.hasOwnProperty.call(PREFIX, k)) return PREFIX[k];
    }
    return null;
}

/** A state named in the address ("Mumbai , Maharashtra - 400001 India") */
function stateFromAddress(text) {
    const t = ` ${String(text || '').replace(/\s+/g, ' ')} `.toLowerCase();
    // longest names first ("West Bengal" before "Bengal", "Andhra Pradesh" before …)
    for (const s of [...STATES].sort((a, b) => b.length - a.length)) {
        if (t.includes(` ${s.toLowerCase()}`) || t.includes(`,${s.toLowerCase()}`)) return s;
    }
    if (/\borissa\b/.test(t)) return 'Odisha';
    if (/\bnew delhi\b/.test(t)) return 'Delhi';
    return null;
}

module.exports = { stateFromPin, stateFromAddress, STATES };
