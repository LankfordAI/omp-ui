import type { PurchasedCredits } from "@omp-ui/core/limits";

export interface CreditsDescription {
  amount: string;
  exactAmount: string;
  state: string | null;
  tone: "copper" | "rose" | "neutral";
  alert: boolean;
}

function shortenDecimal(balance: string): string {
  const dot = balance.indexOf(".");
  if (dot === -1 || balance.length <= dot + 3) return balance;
  return balance.slice(0, dot + 3);
}

export function describeCredits(credits: PurchasedCredits): CreditsDescription {
  const amount = credits.unlimited
    ? "Unlimited credits"
    : credits.balance === null
      ? "Credits"
      : `${shortenDecimal(credits.balance)} credits`;
  const exactAmount = credits.unlimited
    ? "Unlimited credits"
    : credits.balance === null
      ? "Credits"
      : `${credits.balance} credits`;

  if (credits.funding === "credits") {
    return { amount, exactAmount, state: "Paying for requests", tone: "copper", alert: true };
  }
  if (credits.capReached) {
    return { amount, exactAmount, state: "Spend cap reached", tone: "rose", alert: true };
  }
  if (credits.funding === "blocked") {
    return { amount, exactAmount, state: "Not covering requests", tone: "rose", alert: true };
  }
  if (credits.funding === "included") {
    return {
      amount,
      exactAmount,
      state: "Not in use; plan usage remains",
      tone: "neutral",
      alert: false,
    };
  }
  return { amount, exactAmount, state: null, tone: "neutral", alert: false };
}

export function creditsTooltip(credits: PurchasedCredits): string {
  const desc = describeCredits(credits);
  return desc.state !== null ? `${desc.exactAmount} — ${desc.state}` : desc.exactAmount;
}
