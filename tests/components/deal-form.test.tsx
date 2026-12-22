// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/toast";

vi.mock("@/server/actions/deals", () => ({ saveDealAction: async () => ({ ok: true }) }));
import { DealFormButton } from "@/components/pages/deal-form";

afterEach(cleanup);
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const hint = () => screen.queryByTestId("term-accrual")?.textContent ?? null;

describe("deal form: what the deal will accrue over its term", () => {
  it("follows the model, the price, the dates and the billing period; warns when a month's price covers a part of a month", () => {
    render(<ToastProvider><DealFormButton label="Новый дил" sites={[]} advertisers={[]} values={{ paymentBasis: "FLAT_PERIOD", price: "1500", startsAt: "2026-12-24", endsAt: "2026-12-31" }} /></ToastProvider>);
    fireEvent.click(screen.getByText("Новый дил"));
    expect(hint()).toContain("За 8 дн. сервис начислит $387.10");
    expect(hint()).toContain("«Весь срок»");
    fireEvent.change(field("billingPeriod"), { target: { value: "TERM" } });
    expect(hint()).toBe("За 8 дн. сервис начислит $1 500.00.");
    fireEvent.change(field("paymentBasis"), { target: { value: "FLAT_DAILY" } });
    expect(hint()).toContain("$12 000.00");
    expect(hint()).toContain("цена за каждый день");
    fireEvent.change(field("price"), { target: { value: "10" } });
    expect(hint()).toContain("$80.00");
    fireEvent.change(field("endsAt"), { target: { value: "" } });
    expect(hint()).toBeNull();
  });
});
