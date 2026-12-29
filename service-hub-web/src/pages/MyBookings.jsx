import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { bookings as bookingsApi, catalog, payments } from "../api/endpoints";
import { useAsync } from "../lib/useAsync";
import { formatDateTime, formatKES, normalizePhone } from "../lib/format";
import { Alert, Button, Empty, Field, Loading, Slip } from "../components/ui";

function BookingSlip({ booking, onChanged }) {
  const [names, setNames] = useState({
    business: `Business #${booking.business}`,
    service: `Service #${booking.service}`,
  });
  const [summary, setSummary] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const [payOpen, setPayOpen] = useState(false);
  const [method, setMethod] = useState("stk");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState(null);
  const [paying, setPaying] = useState(null);
  const [notice, setNotice] = useState(null);
  const [paymentDetails, setPaymentDetails] = useState(null);

  const timer = useRef(null);

  const active =
    booking.status === "pending" || booking.status === "confirmed";

  const clearPaymentTimer = () => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  useEffect(() => {
    let stop = false;

    Promise.all([
      catalog.business(booking.business),
      catalog.services(booking.business),
    ])
      .then(([business, services]) => {
        if (stop) return;

        const service = services.find(
          (item) => item.id === booking.service
        );

        setNames({
          business: business.name,
          service: service?.name || `Service #${booking.service}`,
        });
      })
      .catch(() => {});

    return () => {
      stop = true;
    };
  }, [booking.business, booking.service]);

  const loadSummary = () =>
    booking.status === "cancelled"
      ? Promise.resolve()
      : payments.summary(booking.id).then(setSummary).catch(() => {});

  useEffect(() => {
    loadSummary();

    return () => clearPaymentTimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.id, booking.status]);

  const cancel = async () => {
    setBusy(true);
    setError(null);

    try {
      await bookingsApi.cancel(booking.id);
      setConfirmCancel(false);
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const outstanding = summary
    ? Number(summary.outstanding_balance)
    : 0;

  const copyValue = async (value, label) => {
    try {
      await navigator.clipboard.writeText(String(value));
      setNotice(`${label} copied.`);
    } catch {
      setError(`Could not copy ${label.toLowerCase()}.`);
    }
  };

  const pollPayment = (paymentId, paymentMethod) => {
    clearPaymentTimer();

    let tries = 0;

    timer.current = setInterval(async () => {
      tries += 1;

      try {
        const payment = await payments.mpesaStatus(paymentId);

        if (payment.status === "succeeded") {
          clearPaymentTimer();

          setPaying(null);
          setPaymentDetails(null);
          setPayOpen(false);
          setNotice("Payment received successfully. Thank you.");

          await loadSummary();
          onChanged();

          return;
        }

        if (
          ["failed", "cancelled", "canceled", "reversed"].includes(
            payment.status
          )
        ) {
          clearPaymentTimer();

          setPaying(null);
          setError(
            "The M-Pesa payment was not completed. You can try again."
          );

          return;
        }

        if (tries >= 18) {
          clearPaymentTimer();

          setPaying("timeout");

          setNotice(
            paymentMethod === "paybill"
              ? "We are still waiting for Safaricom confirmation. Keep your PayBill details and refresh later to check the result."
              : "Still waiting on Safaricom. Refresh this page in a minute to see the result."
          );
        }
      } catch {
        // Retry on the next polling interval.
      }
    }, 5000);
  };

  const pay = async (event) => {
    event.preventDefault();

    setError(null);
    setNotice(null);
    setPhoneError(null);
    setPaymentDetails(null);

    let normalized = null;

    if (method === "stk") {
      normalized = normalizePhone(phone);

      if (!normalized) {
        setPhoneError(
          "Enter a valid Kenyan mobile number, for example 0712 345 678."
        );
        return;
      }
    }

    setPaying("sending");

    try {
      const body = {
        booking: booking.id,
        amount: outstanding.toFixed(2),
      };

      const payment =
        method === "stk"
          ? await payments.initiateMpesa({
              ...body,
              phone_number: normalized,
            })
          : await payments.initiatePaybill(body);

      if (!payment?.id) {
        throw new Error(
          "Payment was initiated, but the response did not include a payment ID."
        );
      }

      if (method === "paybill") {
        setPaymentDetails({
          id: payment.id,
          paybillNumber: payment.paybill_number,
          accountReference: payment.account_reference,
          amount: payment.amount || outstanding,
        });
      }

      setPaying("waiting");
      pollPayment(payment.id, method);
    } catch (err) {
      setPaying(null);
      setError(err.message);
    }
  };

  return (
    <Slip
      title={names.service}
      subtitle={names.business}
      status={booking.status}
      rows={[
        ["When", formatDateTime(booking.start_time)],
        ["Booking", `#${booking.id}`],
        ...(booking.notes ? [["Notes", booking.notes]] : []),
      ]}
      total={booking.price_at_booking}
      totalLabel="Price"
      footer={
        <>
          {summary && booking.status !== "cancelled" ? (
            <div className="balance" style={{ marginTop: 10 }}>
              <span className="muted">
                {outstanding > 0 ? "Balance to pay" : "Paid in full"}
              </span>

              <b>
                {outstanding > 0
                  ? formatKES(outstanding)
                  : formatKES(summary.net_paid)}
              </b>
            </div>
          ) : null}

          <div style={{ marginTop: 12 }}>
            <Alert>{error}</Alert>
            <Alert kind="success">{notice}</Alert>
          </div>

          {payOpen ? (
            <form onSubmit={pay}>
              <div style={{ marginBottom: 14 }}>
                <Field label="Payment method">
                  {() => (
                    <div className="row">
                      <button
                        type="button"
                        className={`btn sm ${
                          method === "stk" ? "solid" : "ghost"
                        }`}
                        onClick={() => {
                          setMethod("stk");
                          setPaymentDetails(null);
                          setError(null);
                          setNotice(null);
                        }}
                      >
                        STK Push
                      </button>

                      <button
                        type="button"
                        className={`btn sm ${
                          method === "paybill" ? "solid" : "ghost"
                        }`}
                        onClick={() => {
                          setMethod("paybill");
                          setPaymentDetails(null);
                          setError(null);
                          setNotice(null);
                        }}
                      >
                        PayBill
                      </button>
                    </div>
                  )}
                </Field>
              </div>

              {method === "stk" ? (
                <Field
                  label="M-Pesa phone number"
                  error={phoneError}
                >
                  {(props) => (
                    <input
                      {...props}
                      className="input"
                      type="tel"
                      inputMode="tel"
                      placeholder="0712 345 678"
                      value={phone}
                      onChange={(event) =>
                        setPhone(event.target.value)
                      }
                    />
                  )}
                </Field>
              ) : (
                <div className="card" style={{ padding: 14, marginBottom: 14 }}>
                  <p className="muted small">
                    Pay using M-Pesa PayBill. We will generate an
                    account reference for this booking.
                  </p>

                  {paymentDetails ? (
                    <>
                      <div className="balance">
                        <span>PayBill number</span>
                        <b>{paymentDetails.paybillNumber || "Unavailable"}</b>
                      </div>

                      <div className="row-actions">
                        {paymentDetails.paybillNumber ? (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() =>
                              copyValue(
                                paymentDetails.paybillNumber,
                                "PayBill number"
                              )
                            }
                          >
                            Copy number
                          </button>
                        ) : null}
                      </div>

                      <div className="balance" style={{ marginTop: 12 }}>
                        <span>Account reference</span>
                        <b>{paymentDetails.accountReference || "Unavailable"}</b>
                      </div>

                      <div className="row-actions">
                        {paymentDetails.accountReference ? (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() =>
                              copyValue(
                                paymentDetails.accountReference,
                                "Account reference"
                              )
                            }
                          >
                            Copy reference
                          </button>
                        ) : null}
                      </div>

                      <div className="balance" style={{ marginTop: 12 }}>
                        <span>Amount to pay</span>
                        <b>{formatKES(paymentDetails.amount)}</b>
                      </div>

                      <p className="muted small" style={{ marginTop: 12 }}>
                        Open M-Pesa, select Lipa na M-Pesa, then PayBill.
                        Enter the PayBill number, account reference and
                        exact amount shown above.
                      </p>
                    </>
                  ) : (
                    <p className="small muted">
                      Select PayBill and generate your payment details.
                    </p>
                  )}
                </div>
              )}

              {paying === "waiting" ? (
                <p className="muted small">
                  <span className="spinner" aria-hidden="true" />
                  {method === "stk"
                    ? "Approve the prompt on your phone. We’ll update here."
                    : "Waiting for your PayBill payment confirmation..."}
                </p>
              ) : null}

              {paying === "timeout" ? (
                <p className="muted small">
                  Payment confirmation is still pending. Your payment
                  details remain available above.
                </p>
              ) : null}

              <div className="row">
                {!paymentDetails && paying !== "timeout" ? (
                  <Button
                    type="submit"
                    className="sm"
                    busy={paying === "sending"}
                    disabled={paying === "waiting" || outstanding <= 0}
                  >
                    {method === "stk"
                      ? `Send prompt for ${formatKES(outstanding)}`
                      : `Generate PayBill details`}
                  </Button>
                ) : null}

                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={paying === "sending" || paying === "waiting"}
                  onClick={() => {
                    clearPaymentTimer();
                    setPayOpen(false);
                    setPaying(null);
                    setPaymentDetails(null);
                  }}
                >
                  Close
                </button>
              </div>
            </form>
          ) : (
            <div className="row-actions" style={{ marginTop: 0 }}>
              {active && outstanding > 0 ? (
                <button
                  className="btn sm"
                  onClick={() => {
                    setPayOpen(true);
                    setNotice(null);
                    setError(null);
                  }}
                >
                  Pay with M-Pesa
                </button>
              ) : null}

              {active && !confirmCancel ? (
                <button
                  className="btn danger sm"
                  onClick={() => setConfirmCancel(true)}
                >
                  Cancel booking
                </button>
              ) : null}

              {confirmCancel ? (
                <>
                  <Button
                    className="danger solid sm"
                    busy={busy}
                    onClick={cancel}
                  >
                    Yes, cancel it
                  </Button>

                  <button
                    className="btn ghost sm"
                    disabled={busy}
                    onClick={() => setConfirmCancel(false)}
                  >
                    Keep booking
                  </button>
                </>
              ) : null}
            </div>
          )}
        </>
      }
    />
  );
}

export default function MyBookings() {
  const { data, error, loading, reload } = useAsync(
    () => bookingsApi.list(),
    []
  );

  const [tab, setTab] = useState("all");

  const all = data || [];

  const statusTabs = [
    { key: "all", label: "All" },
    { key: "pending", label: "Pending" },
    { key: "confirmed", label: "Confirmed" },
    { key: "completed", label: "Completed" },
    { key: "cancelled", label: "Cancelled" },
  ];

  const counts = statusTabs.reduce((result, item) => {
    result[item.key] =
      item.key === "all"
        ? all.length
        : all.filter((booking) => booking.status === item.key).length;
    return result;
  }, {});

  const shown = all
    .filter((booking) => tab === "all" || booking.status === tab)
    .sort((a, b) => {
      const aTime = new Date(a.start_time).getTime();
      const bTime = new Date(b.start_time).getTime();

      // Upcoming bookings first; completed/cancelled bookings newest first.
      if (tab === "completed" || tab === "cancelled") {
        return bTime - aTime;
      }

      return aTime - bTime;
    });

  const emptyMessages = {
    all: {
      title: "No bookings yet",
      description: "When you book a service it will show up here.",
    },
    pending: {
      title: "No pending bookings",
      description: "Bookings awaiting confirmation will appear here.",
    },
    confirmed: {
      title: "No confirmed bookings",
      description: "Your confirmed bookings will appear here.",
    },
    completed: {
      title: "No completed bookings",
      description: "Bookings you have completed will appear here.",
    },
    cancelled: {
      title: "No cancelled bookings",
      description: "Bookings you have cancelled will appear here.",
    },
  };

  const empty = emptyMessages[tab];

  return (
    <div className="container page">
      <div className="page-head">
        <h1 style={{ fontSize: "clamp(1.8rem, 4vw, 2.4rem)" }}>
          My bookings
        </h1>
      </div>

      <div
        className="tabs"
        role="tablist"
        aria-label="Booking status filter"
      >
        {statusTabs.map((item) => (
          <button
            key={item.key}
            id={`booking-tab-${item.key}`}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            aria-controls="booking-list-panel"
            onClick={() => setTab(item.key)}
          >
            {item.label} ({counts[item.key]})
          </button>
        ))}
      </div>

      {error ? (
        <Alert>
          {error.message}{" "}
          <button className="btn ghost sm" onClick={reload}>
            Try again
          </button>
        </Alert>
      ) : loading ? (
        <Loading label="Loading your bookings…" />
      ) : shown.length === 0 ? (
        <div
          id="booking-list-panel"
          role="tabpanel"
          aria-labelledby={`booking-tab-${tab}`}
        >
          <Empty
            title={empty.title}
            action={
              tab === "all" ? (
                <Link
                  className="btn"
                  to="/"
                  style={{ marginTop: 14 }}
                >
                  Find a service
                </Link>
              ) : null
            }
          >
            {empty.description}
          </Empty>
        </div>
      ) : (
        <div
          id="booking-list-panel"
          role="tabpanel"
          aria-labelledby={`booking-tab-${tab}`}
          className="slips"
        >
          {shown.map((booking) => (
            <BookingSlip
              key={booking.id}
              booking={booking}
              onChanged={reload}
            />
          ))}
        </div>
      )}
    </div>
  );
}
