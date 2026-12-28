
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { bookings, checkout } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { formatDateTime, formatKES, normalizePhone } from "../lib/format";
import { Alert, Button, Field, Slip } from "../components/ui";
import { stashKey } from "./Book";

function useNow(interval = 1000) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(t);
  }, [interval]);

  return now;
}

function loadStash(id, fromState) {
  if (fromState && fromState.checkout?.id === id) return fromState;

  try {
    return JSON.parse(sessionStorage.getItem(stashKey(id)));
  } catch {
    return null;
  }
}

function getPayment(data) {
  return data?.payment || data?.data?.payment || data?.data || data;
}

const Steps = ({ current }) => (
  <ol className="steps" aria-label="Progress">
    <li data-n="1" className="done">Your booking</li>
    <li
      data-n="2"
      aria-current={current === 2 ? "step" : undefined}
      className={current > 2 ? "done" : ""}
    >
      Pay with M-Pesa
    </li>
    <li data-n="3" aria-current={current === 3 ? "step" : undefined}>
      Confirmed
    </li>
  </ol>
);

export default function Pay() {
  const { checkoutId } = useParams();
  const location = useLocation();
  const { isAuthed } = useAuth();

  const [stash] = useState(() => loadStash(checkoutId, location.state));

  const [phone, setPhone] = useState(stash?.summary?.phone || "");
  const [paymentMethod, setPaymentMethod] = useState("stk");
  const [phase, setPhase] = useState("form");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [phoneError, setPhoneError] = useState(null);
  const [sentAt, setSentAt] = useState(null);

  const [paymentId, setPaymentId] = useState(null);
  const [paymentDetails, setPaymentDetails] = useState(null);
  const [copied, setCopied] = useState(null);

  const now = useNow();
  const pollRef = useRef(null);
  const statusCheckRef = useRef(false);

  const expiresAt = stash
    ? new Date(stash.checkout.expires_at).getTime()
    : 0;

  const msLeft = Math.max(0, expiresAt - now);

  // Once payment initiation succeeds, checkout expiry must not interrupt
  // payment-status polling.
  const expired = stash && msLeft === 0 && phase === "form";

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // Existing STK Push booking-status polling for signed-in customers.
  useEffect(() => {
    if (
      phase !== "waiting" ||
      paymentMethod !== "stk" ||
      !isAuthed ||
      !stash
    ) {
      return undefined;
    }

    const check = async () => {
      try {
        const booking = await bookings.get(stash.booking.id);

        if (
          booking.status === "confirmed" ||
          booking.status === "completed"
        ) {
          setPhase("confirmed");
        } else if (booking.status === "cancelled") {
          setError("This booking was cancelled, so payment can’t continue.");
          setPhase("stopped");
        }
      } catch {
        // Keep checking.
      }
    };

    check();
    pollRef.current = setInterval(check, 4000);

    return stopPolling;
  }, [phase, paymentMethod, isAuthed, stash, stopPolling]);

  // PayBill polling works for both guests and signed-in customers.
  useEffect(() => {
    if (
      phase !== "waiting" ||
      paymentMethod !== "paybill" ||
      !paymentId
    ) {
      return undefined;
    }

    let active = true;

    const checkPayment = async () => {
      if (statusCheckRef.current) return;

      statusCheckRef.current = true;

      try {
        const result = await checkout.paymentStatus(
          checkoutId,
          paymentId,
          stash.guestToken
        );

        if (!active) return;

        const payment = getPayment(result);
        const status = String(payment?.status || "").toLowerCase();

        setPaymentDetails((previous) => ({
          ...previous,
          ...payment,
        }));

        if (status === "succeeded") {
          setPhase("confirmed");
          stopPolling();
        } else if (
          ["failed", "cancelled", "canceled", "reversed"].includes(status)
        ) {
          setError(
            "The PayBill payment was not completed. Please check your M-Pesa transaction and try again if necessary."
          );
          setPhase("stopped");
          stopPolling();
        }
      } catch {
        // A temporary status-request failure should not stop polling.
      } finally {
        statusCheckRef.current = false;
      }
    };

    checkPayment();
    pollRef.current = setInterval(checkPayment, 4000);

    return () => {
      active = false;
      stopPolling();
    };
  }, [
    phase,
    paymentMethod,
    paymentId,
    checkoutId,
    stash,
    stopPolling,
  ]);

  useEffect(() => {
    if (phase === "confirmed" || expired || phase === "stopped") {
      stopPolling();
    }
  }, [phase, expired, stopPolling]);

  const sendSTK = useCallback(async () => {
    setError(null);

    const normalized = normalizePhone(phone);

    if (!normalized) {
      setPhoneError(
        "Enter a valid Kenyan mobile number, for example 0712 345 678."
      );
      return;
    }

    setPhoneError(null);
    setSending(true);

    try {
      await checkout.pay(checkoutId, normalized, stash.guestToken);

      setSentAt(Date.now());
      setPaymentMethod("stk");
      setPhase("waiting");
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }, [phone, checkoutId, stash]);

  const sendPayBill = useCallback(async () => {
    setError(null);
    setPaymentDetails(null);
    setPaymentId(null);
    setSending(true);

    try {
      const result = await checkout.paybill(
        checkoutId,
        stash.guestToken
      );

      const payment = getPayment(result);

      const id =
        payment?.id ??
        payment?.payment_id ??
        result?.payment_id;

      if (!id) {
        throw new Error(
          "PayBill was initiated, but the server did not return a payment ID. Please check your payment records before retrying."
        );
      }

      setPaymentId(id);

      setPaymentDetails({
        ...payment,
        paybill_number:
          payment?.paybill_number ??
          result?.paybill_number ??
          payment?.short_code ??
          result?.short_code,
        account_reference:
          payment?.account_reference ??
          result?.account_reference,
      });

      setPaymentMethod("paybill");
      setPhase("waiting");
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }, [checkoutId, stash]);

  const copyValue = async (label, value) => {
    if (!value) return;

    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setError("Unable to copy automatically. Please select and copy the value.");
    }
  };

  if (!stash) {
    return (
      <div className="container page narrow">
        <h1 style={{ fontSize: "2rem" }}>
          We can’t find this checkout
        </h1>
        <p className="muted" style={{ margin: "12px 0 20px" }}>
          It may have expired, or it was opened in a different browser.
          Start a new booking to continue.
        </p>
        <Link className="btn" to="/">
          Browse businesses
        </Link>
      </div>
    );
  }

  const { summary, checkout: co } = stash;

  const mins = Math.floor(msLeft / 60000);
  const secs = String(Math.floor((msLeft % 60000) / 1000)).padStart(2, "0");

  const paybillNumber = paymentDetails?.paybill_number;
  const accountReference = paymentDetails?.account_reference;

  const slip = (
    <Slip
      title={summary.serviceName}
      subtitle={summary.businessName}
      status={phase === "confirmed" ? "confirmed" : "pending"}
      rows={[
        ["When", formatDateTime(summary.startTime)],
        ...(summary.staffName ? [["With", summary.staffName]] : []),
        ["Booking", `#${stash.booking.id}`],
      ]}
      total={co.amount_due}
      totalLabel={`Amount due (${co.currency})`}
    />
  );

  return (
    <div className="container page">
      <h1
        style={{
          fontSize: "clamp(1.7rem, 4vw, 2.4rem)",
          marginBottom: 20,
        }}
      >
        {phase === "confirmed" ? "You’re booked" : "Pay with M-Pesa"}
      </h1>

      <Steps current={phase === "confirmed" ? 3 : 2} />

      <div className="flow">
        <div>
          {phase === "confirmed" ? (
            <div className="waiting" style={{ textAlign: "left" }}>
              <div
                className="success-mark"
                style={{ margin: "0 0 14px" }}
                aria-hidden="true"
              >
                ✓
              </div>

              <h2>Payment received</h2>

              <p style={{ marginTop: 10 }}>
                Your booking at {summary.businessName} for{" "}
                {formatDateTime(summary.startTime)} is confirmed.
              </p>

              <div className="row" style={{ marginTop: 18 }}>
                <Link className="btn" to="/bookings">
                  View my bookings
                </Link>
                <Link className="btn secondary" to="/">
                  Book something else
                </Link>
              </div>
            </div>
          ) : expired ? (
            <>
              <Alert>
                This checkout has expired and the slot was released.
              </Alert>
              <Link className="btn" to={`/book/${summary.businessId}`}>
                Book again
              </Link>
            </>
          ) : phase === "waiting" ? (
            <div className="waiting" style={{ textAlign: "left" }}>
              {paymentMethod === "stk" ? (
                <>
                  <div
                    className="phone-ring"
                    style={{ margin: "0 0 14px" }}
                    aria-hidden="true"
                  >
                    <svg viewBox="0 0 24 24">
                      <rect x="7" y="2.5" width="10" height="19" rx="2" />
                      <path d="M11 18.5h2" />
                    </svg>
                  </div>

                  <h2>Check your phone</h2>

                  <p style={{ marginTop: 10 }}>
                    We’ve sent an M-Pesa prompt for{" "}
                    {formatKES(co.amount_due)} to{" "}
                    <b>{normalizePhone(phone)}</b>. Enter your M-Pesa PIN
                    to approve it.
                  </p>

                  {isAuthed ? (
                    <p className="muted small">
                      <span className="spinner" aria-hidden="true" />{" "}
                      Waiting for Safaricom to confirm. This page updates
                      by itself.
                    </p>
                  ) : (
                    <Alert kind="info">
                      Once Safaricom confirms payment we’ll email your
                      confirmation to {summary.email || "you"}. You can
                      close this page.
                    </Alert>
                  )}

                  <div className="row" style={{ marginTop: 14 }}>
                    <Button
                      className="secondary"
                      busy={sending}
                      disabled={Date.now() - sentAt < 30000}
                      onClick={sendSTK}
                    >
                      Didn’t get a prompt? Send again
                    </Button>

                    {isAuthed ? (
                      <Link to="/bookings" className="btn ghost">
                        Go to my bookings
                      </Link>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <h2>Complete your PayBill payment</h2>

                  <p className="muted" style={{ marginTop: 8 }}>
                    Use the details below to pay{" "}
                    <b>{formatKES(co.amount_due)}</b> through M-Pesa.
                  </p>

                  <div
                    style={{
                      border: "1px solid var(--line, #ddd)",
                      borderRadius: 12,
                      padding: 18,
                      marginTop: 18,
                    }}
                  >
                    <p className="muted small">PayBill number</p>

                    <div className="row" style={{ alignItems: "center" }}>
                      <strong style={{ fontSize: "1.5rem" }}>
                        {paybillNumber || "Loading…"}
                      </strong>

                      {paybillNumber ? (
                        <Button
                          className="secondary"
                          onClick={() =>
                            copyValue("PayBill number", paybillNumber)
                          }
                        >
                          {copied === "PayBill number" ? "Copied" : "Copy"}
                        </Button>
                      ) : null}
                    </div>

                    <hr style={{ margin: "16px 0", opacity: 0.25 }} />

                    <p className="muted small">Account number / reference</p>

                    <div className="row" style={{ alignItems: "center" }}>
                      <strong
                        style={{
                          fontSize: "1.25rem",
                          overflowWrap: "anywhere",
                        }}
                      >
                        {accountReference || "Loading…"}
                      </strong>

                      {accountReference ? (
                        <Button
                          className="secondary"
                          onClick={() =>
                            copyValue("Account reference", accountReference)
                          }
                        >
                          {copied === "Account reference" ? "Copied" : "Copy"}
                        </Button>
                      ) : null}
                    </div>

                    <hr style={{ margin: "16px 0", opacity: 0.25 }} />

                    <p className="muted small">Amount</p>
                    <strong style={{ fontSize: "1.25rem" }}>
                      {formatKES(co.amount_due)}
                    </strong>
                  </div>

                  <h3 style={{ marginTop: 22 }}>How to pay</h3>

                  <ol style={{ paddingLeft: 22, lineHeight: 1.9 }}>
                    <li>Open M-Pesa on your phone.</li>
                    <li>Select Lipa na M-Pesa.</li>
                    <li>Select Pay Bill.</li>
                    <li>Enter the PayBill number shown above.</li>
                    <li>Enter the account reference shown above.</li>
                    <li>Enter the exact amount shown above.</li>
                    <li>Enter your M-Pesa PIN and confirm.</li>
                  </ol>

                  <Alert kind="info">
                    Keep this page open. We’ll automatically check your
                    payment status and confirm your booking when Safaricom
                    reports a successful payment.
                  </Alert>

                  <p className="muted small">
                    <span className="spinner" aria-hidden="true" />{" "}
                    Waiting for payment confirmation…
                  </p>

                  {paymentDetails?.mpesa_receipt_number ? (
                    <p className="small">
                      M-Pesa receipt:{" "}
                      <strong>{paymentDetails.mpesa_receipt_number}</strong>
                    </p>
                  ) : null}
                </>
              )}
            </div>
          ) : phase === "stopped" ? (
            <>
              <Alert>{error}</Alert>
              <Link className="btn" to="/">
                Browse businesses
              </Link>
            </>
          ) : (
            <>
              <Alert>{error}</Alert>

              <p className="muted">
                Hold your slot by paying within{" "}
                <span className="countdown" aria-live="off">
                  {mins}:{secs}
                </span>.
              </p>

              <fieldset
                style={{
                  border: 0,
                  padding: 0,
                  margin: "20px 0",
                }}
              >
                <legend
                  className="label"
                  style={{ fontWeight: 600, marginBottom: 8 }}
                >
                  Choose payment method
                </legend>

                <div className="radio-rows" role="radiogroup">
                  <label>
                    <input
                      type="radio"
                      name="paymentMethod"
                      value="stk"
                      checked={paymentMethod === "stk"}
                      onChange={() => setPaymentMethod("stk")}
                    />
                    <span className="grow">
                      STK Push
                      <small>
                        Receive a payment prompt on your phone.
                      </small>
                    </span>
                  </label>

                  <label>
                    <input
                      type="radio"
                      name="paymentMethod"
                      value="paybill"
                      checked={paymentMethod === "paybill"}
                      onChange={() => setPaymentMethod("paybill")}
                    />
                    <span className="grow">
                      PayBill
                      <small>
                        Pay manually using a PayBill number and account
                        reference.
                      </small>
                    </span>
                  </label>
                </div>
              </fieldset>

              {paymentMethod === "stk" ? (
                <>
                  <Field
                    label="M-Pesa phone number"
                    error={phoneError}
                    hint="We’ll send a payment prompt to this number."
                  >
                    {(p) => (
                      <input
                        {...p}
                        className="input"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        placeholder="0712 345 678"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        style={{ maxWidth: 320 }}
                      />
                    )}
                  </Field>

                  <Button busy={sending} onClick={sendSTK}>
                    Send M-Pesa prompt for {formatKES(co.amount_due)}
                  </Button>
                </>
              ) : (
                <>
                  <p className="muted small">
                    We’ll generate a unique account reference for this
                    booking. You’ll receive the PayBill instructions on
                    the next screen.
                  </p>

                  <Button busy={sending} onClick={sendPayBill}>
                    Generate PayBill instructions
                  </Button>
                </>
              )}
            </>
          )}
        </div>

        <aside>{slip}</aside>
      </div>
    </div>
  );
}
