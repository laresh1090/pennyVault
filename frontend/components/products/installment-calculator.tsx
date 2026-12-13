"use client";

import { useState } from "react";

const MONTHS = [3, 4, 5, 6];

function naira(n: number) {
  return "₦" + Math.round(n).toLocaleString("en-NG");
}

function toNumber(v: string) {
  return parseFloat(String(v).replace(/[^0-9.]/g, "")) || 0;
}

/** Hero installment calculator (rebuilt from the reference pennyvault.js "installment calculator"). */
export default function InstallmentCalculator({ initialPrice = "1,000,000" }: { initialPrice?: string }) {
  const [price, setPrice] = useState(initialPrice);
  const [months, setMonths] = useState(3);
  // Incremented on every change; used as the key of the amount so the "bump" animation replays.
  const [bump, setBump] = useState(0);

  const monthly = toNumber(price) / months;

  return (
    <div className="pv-calc wow fadeInUp" data-wow-delay=".4s" data-pv-calc>
      <div className="pv-calc-head">
        <span className="pv-calc-icon"><i className="fa-regular fa-calculator"></i></span>
        <div className="pv-calc-label">Installment calculator</div>
        <span className="pv-live">Live</span>
      </div>
      <label htmlFor="calc-price" className="pv-calc-small">Item price</label>
      <div className="pv-price-input">
        <span>₦</span>
        <input
          id="calc-price"
          name="price"
          inputMode="numeric"
          value={price}
          aria-label="Item price in Naira"
          onChange={(e) => {
            const n = toNumber(e.target.value);
            setPrice(n ? n.toLocaleString("en-NG") : "");
            setBump((b) => b + 1);
          }}
        />
      </div>

      <div className="pv-months" role="group" aria-label="Number of months">
        {MONTHS.map((m) => (
          <button
            key={m}
            type="button"
            className={m === months ? "active" : undefined}
            data-months={m}
            onClick={() => {
              setMonths(m);
              setBump((b) => b + 1);
            }}
          >
            {m} mo
          </button>
        ))}
      </div>

      <div className="pv-calc-result">
        <div className="pv-calc-small">Customer pays</div>
        <div className="pv-calc-out">
          <span key={bump} className="pv-amount bump" data-out="monthly">{naira(monthly)}</span><span className="pv-per">/ month</span>
        </div>
        <div className="pv-bars" data-out="bars">
          {Array.from({ length: months }, (_, i) => (
            <i key={i} className={i === 0 ? "on" : undefined}></i>
          ))}
        </div>
        <div className="pv-calc-note"><b data-out="months">{months}</b> payments, first one today</div>
      </div>
    </div>
  );
}
