
import { useEffect, useMemo, useState } from "react";

import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { catalog, checkout } from "../api/endpoints";

import { useAuth } from "../auth/AuthContext";

import { useAsync } from "../lib/useAsync";

import {
  formatDateTime,
  formatDuration,
  formatKES,
  label12h,
  localToISO,
  normalizePhone,
  timeOptions,
  todayISODate,
} from "../lib/format";

import { Alert, Button, Field, Loading, Slip } from "../components/ui";

export const stashKey = (id) => `servicehub.checkout.${id}`;

export default function Book() {
  const { businessId } = useParams();

  const [params] = useSearchParams();

  const navigate = useNavigate();

  const { isAuthed, email: accountEmail } = useAuth();

  const { data, error, loading } = useAsync(
    () => Promise.all([catalog.business(businessId), catalog.services(businessId)]),
    [businessId]
  );

  const [serviceId, setServiceId] = useState(params.get("service") || "");
  const [staffId, setStaffId] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");

  const [guest, setGuest] = useState({
    full_name: "",
    email: "",
    phone_number: "",
  });

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});

  // Occupied reservations returned by the public availability endpoint.
  const [occupiedSlots, setOccupiedSlots] = useState([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState(null);

  const today = todayISODate();

  const slots = useMemo(() => {
    const all = timeOptions(7, 20, 30);

    if (date !== today) return all;

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();

    return all.filter((t) => {
      const [h, m] = t.split(":").map(Number);
      return h * 60 + m > nowMin + 15;
    });
  }, [date, today]);

  // Fetch occupied reservations whenever the business or selected date changes.
  useEffect(() => {
    if (!date || !businessId) {
      setOccupiedSlots([]);
      setAvailabilityError(null);
      setAvailabilityLoading(false);
      return;
    }

    let active = true;

    const fetchOccupiedSlots = async () => {
      setAvailabilityLoading(true);
      setAvailabilityError(null);
      setOccupiedSlots([]);

      try {
        const response = await catalog.occupiedSlots(businessId, date);

        if (!active) return;

        setOccupiedSlots(
          Array.isArray(response.occupied_slots)
            ? response.occupied_slots
            : []
        );
      } catch (err) {
        if (!active) return;

        setAvailabilityError(
          err.message || "Unable to retrieve available booking times."
        );
      } finally {
        if (active) {
          setAvailabilityLoading(false);
        }
      }
    };

    fetchOccupiedSlots();

    return () => {
      active = false;
    };
  }, [businessId, date]);

  if (loading) {
    return (
      <div className="container page">
        <Loading label="Loading booking form…" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="container page">
        <Alert>
          {error.status === 404
            ? "This business isn’t available for booking."
            : error.message}
        </Alert>

        <Link to="/">Back to all businesses</Link>
      </div>
    );
  }

  const [business, services] = data;

  const staff = business.staff_members || business.staff_member || [];

  const service = services.find(
    (s) => String(s.id) === String(serviceId)
  );

  const start = date && time ? localToISO(date, time) : null;

  // Check whether a proposed booking overlaps an existing reservation.
  const isSlotBlocked = (slotTime) => {
    if (!date || !service || !slotTime) return false;

    const slotStart = new Date(localToISO(date, slotTime)).getTime();
    const durationMinutes = Number(services.duration_minutes);

    if (!Number.isFinite(slotStart) || durationMinutes <= 0) {
      return true;
    }

    const slotEnd = slotStart + durationMinutes * 60 * 1000;

    const overlappingReservations = occupiedSlots.filter((reservation) => {
      const reservationStart = new Date(reservation.start_time).getTime();
      const reservationEnd = new Date(reservation.end_time).getTime();

      if (
        !Number.isFinite(reservationStart) || !Number.isFinite(reservationEnd)
      ) {
        return false;
      }
      return slotStart < reservationEnd && slotEnd > reservationStart;
    });

    if (overlappingReservations.length === 0) return false;

    // SPECIFIC STAFF SELECTED
    // Only reservations assigned to this staff member block the slot
    // Reservations made using Anyone available are ignored here.
    if (staffId) {
      return overlappingReservations.some(
        (reservation) => String(reservation.staff_member_id) === String(staffId)
      );
    }

    // ANYONE AVAILABLE:
    // An unassigned reservation blocks the slot because its staff allocation is unknown.
    const hasUnassignedReservation = overlappingReservations.some(
      (reservation) => reservation.staff_member_id == null
    );

    if (hasUnassignedReservation) return true;

    // If every staff member is occupied, the slot is unavailable
    if (staff.length === 0) return true;

    return staff.every((member) => 
      overlappingReservations.some(
        (reservation) => String(reservation.staff_member_id) === String(member.id)
      ));
  };

  const setG = (k) => (e) =>
    setGuest((g) => ({ ...g, [k]: e.target.value }));

  const validate = () => {
    const errs = {};

    if (!service) errs.service = "Choose a service.";

    if (!date) errs.date = "Pick a day.";

    if (date && !time) errs.time = "Pick a time.";

    if (date && time && availabilityError) {
      errs.time = "Availability could not be checked. Please try again.";
    }

    if (date && time && !availabilityLoading && isSlotBlocked(time)) {
      errs.time = "This time is already booked. Please choose another time.";
    }

    if (!isAuthed) {
      if (!guest.full_name.trim()) {
        errs.full_name = "Enter your name.";
      }

      if (!/^\S+@\S+\.\S+$/.test(guest.email)) {
        errs.email = "Enter a valid email address.";
      }

      if (!normalizePhone(guest.phone_number)) {
        errs.phone_number =
          "Enter a valid Kenyan mobile number, for example 0712 345 678.";
      }
    }

    return errs;
  };

  const onSubmit = async (e) => {
    e.preventDefault();

    setFormError(null);

    const errs = validate();

    setFieldErrors(errs);

    if (availabilityLoading) {
      setFormError("Please wait while we check the available times.");
      return;
    }

    if (Object.keys(errs).length) return;

    setSubmitting(true);

    const base = {
      business_id: Number(businessId),
      service_id: Number(serviceId),
      staff_member_id: staffId ? Number(staffId) : null,
      start_time: start,
      notes: notes.trim(),
    };

    try {
      const res = isAuthed
        ? await checkout.create(base)
        : await checkout.guest({
            ...base,
            full_name: guest.full_name.trim(),
            email: guest.email.trim(),
            phone_number: normalizePhone(guest.phone_number),
          });

      const stash = {
        checkout: res.checkout,
        booking: res.booking,
        guestToken: res.guest_access_token || null,

        summary: {
          businessId: business.id,
          businessName: business.name,
          serviceName: service.name,
          startTime: start,
          phone: isAuthed ? "" : guest.phone_number,
          email: isAuthed ? accountEmail : guest.email,
          staffName:
            staff.find((m) => String(m.id) === String(staffId))
              ?.display_name || "",
        },
      };

      try {
        sessionStorage.setItem(
          stashKey(res.checkout.id),
          JSON.stringify(stash)
        );
      } catch {
        // Handled on the pay page.
      }

      navigate(`/checkout/${res.checkout.id}`, { state: stash });
    } catch (err) {
      setFormError(err.message);

      const mapped = {};

      if (err.fields.start_time) mapped.time = err.fields.start_time;
      if (err.fields.email) mapped.email = err.fields.email;
      if (err.fields.phone_number) {
        mapped.phone_number = err.fields.phone_number;
      }
      if (err.fields.full_name) mapped.full_name = err.fields.full_name;

      setFieldErrors(mapped);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container page">
      <p className="small" style={{ marginBottom: 20 }}>
        <Link to={`/businesses/${business.id}`}>
          ← {business.name}
        </Link>
      </p>

      <h1
        style={{
          fontSize: "clamp(1.7rem, 4vw, 2.4rem)",
          marginBottom: 20,
        }}
      >
        Book at {business.name}
      </h1>

      <ol className="steps" aria-label="Progress">
        <li data-n="1" aria-current="step">Your booking</li>
        <li data-n="2">Pay with M-Pesa</li>
        <li data-n="3">Confirmed</li>
      </ol>

      <form className="flow" onSubmit={onSubmit} noValidate>
        <div>
          <Alert>{formError}</Alert>

          <fieldset
            style={{
              border: 0,
              padding: 0,
              margin: "0 0 24px",
            }}
          >
            <legend
              className="label"
              style={{ fontWeight: 600, marginBottom: 6 }}
            >
              Service
            </legend>

            {services.length === 0 ? (
              <Alert kind="info">
                This business has no bookable services yet.
              </Alert>
            ) : (
              <div
                className="radio-rows"
                role="radiogroup"
                aria-label="Service"
              >
                {services.map((s) => (
                  <label key={s.id}>
                    <input
                      type="radio"
                      name="service"
                      value={s.id}
                      checked={String(serviceId) === String(s.id)}
                      onChange={() => {
                        setServiceId(String(s.id));
                        setTime("");
                      }}
                    />

                    <span className="grow">
                      {s.name}
                      <small>{formatDuration(s.duration_minutes)}</small>
                    </span>

                    <b>{formatKES(s.price)}</b>
                  </label>
                ))}
              </div>
            )}

            {fieldErrors.service ? (
              <div className="field">
                <div className="error">{fieldErrors.service}</div>
              </div>
            ) : null}
          </fieldset>

          {staff.length ? (
            <Field label="Who would you like to see?">
              {(p) => (
                <select
                  {...p}
                  className="input"
                  value={staffId}
                  onChange={(e) => {
                    setStaffId(e.target.value);
                    setTime("");
                  }}
                >
                  <option value="">Anyone available</option>

                  {staff.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.display_name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}

          <Field label="Day" error={fieldErrors.date}>
            {(p) => (
              <input
                {...p}
                className="input"
                type="date"
                min={today}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setTime("");
                }}
                style={{ maxWidth: 240 }}
              />
            )}
          </Field>

          <fieldset
            style={{
              border: 0,
              padding: 0,
              margin: "0 0 20px",
            }}
          >
            <legend
              className="label"
              style={{ fontWeight: 600, marginBottom: 6 }}
            >
              Time
            </legend>

            {!date ? (
              <p className="muted small" style={{ margin: 0 }}>
                Pick a day to see times.
              </p>
            ) : availabilityLoading ? (
              <p className="muted small" style={{ margin: 0 }}>
                Checking available times…
              </p>
            ) : availabilityError ? (
              <Alert>
                {availabilityError}
                {" "}Please try selecting the date again.
              </Alert>
            ) : slots.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                No more times today. Try another day.
              </p>
            ) : (
              <>
                <div className="time-grid">
                  {slots.map((t) => {
                    const blocked = isSlotBlocked(t);

                    return (
                      <label
                        key={t}
                        className={blocked ? "time-slot-unavailable" : ""}
                        title={
                          blocked
                            ? "This time is already booked"
                            : "Available"
                        }
                        aria-disabled={blocked}
                      >
                        <input
                          type="radio"
                          name="time"
                          value={t}
                          checked={time === t}
                          disabled={blocked}
                          onChange={() => setTime(t)}
                        />

                        <span>
                          {label12h(t)}
                          {blocked ? " — Booked" : ""}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="small muted" style={{ marginTop: 10 }}>
                  <span style={{ marginRight: 14 }}>
                    <span
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        background: "var(--border, #ccc)",
                        marginRight: 5,
                        borderRadius: 2,
                      }}
                    />
                    Available
                  </span>

                  <span>
                    <span
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        background: "#999",
                        marginRight: 5,
                        borderRadius: 2,
                      }}
                    />
                    Already booked
                  </span>
                </div>
              </>
            )}

            {fieldErrors.time ? (
              <div className="field">
                <div
                  className="error"
                  style={{ marginTop: 8 }}
                >
                  {fieldErrors.time}
                </div>
              </div>
            ) : null}

            <p className="hint muted small" style={{ marginTop: 8 }}>
              The business confirms your slot when you pay. If it’s taken
              or outside working hours, you’ll be told here.
            </p>
          </fieldset>

          <Field
            label="Notes (optional)"
            hint="Anything the business should know before you arrive."
          >
            {(p) => (
              <textarea
                {...p}
                className="input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={500}
              />
            )}
          </Field>

          {!isAuthed ? (
            <>
              <h2
                style={{
                  fontSize: "1.2rem",
                  margin: "32px 0 6px",
                }}
              >
                Your details
              </h2>

              <p className="muted small">
                Booking as a guest. Already have an account?{" "}
                <Link
                  to="/login"
                  state={{
                    from: `/book/${businessId}?service=${serviceId}`,
                  }}
                >
                  Sign in
                </Link>{" "}
                to see this booking later.
              </p>

              <Field
                label="Full name"
                error={fieldErrors.full_name}
              >
                {(p) => (
                  <input
                    {...p}
                    className="input"
                    autoComplete="name"
                    value={guest.full_name}
                    onChange={setG("full_name")}
                  />
                )}
              </Field>

              <div className="grid-2">
                <Field
                  label="Email"
                  error={fieldErrors.email}
                  hint="Your confirmation is sent here."
                >
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      type="email"
                      autoComplete="email"
                      value={guest.email}
                      onChange={setG("email")}
                    />
                  )}
                </Field>

                <Field
                  label="M-Pesa phone number"
                  error={fieldErrors.phone_number}
                >
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      placeholder="0712 345 678"
                      value={guest.phone_number}
                      onChange={setG("phone_number")}
                    />
                  )}
                </Field>
              </div>
            </>
          ) : null}
        </div>

        <aside>
          <Slip
            title={service ? service.name : "Choose a service"}
            subtitle={business.name}
            rows={[
              ["When", start ? formatDateTime(start) : "Not chosen yet"],
              [
                "Duration",
                service ? formatDuration(service.duration_minutes) : "—",
              ],
              ...(staffId
                ? [
                    [
                      "With",
                      staff.find((m) => String(m.id) === String(staffId))
                        ?.display_name || "—",
                    ],
                  ]
                : []),
            ]}
            total={service ? service.price : undefined}
            totalLabel="You pay"
            footer={
              <Button
                type="submit"
                busy={submitting}
                className="block"
                style={{ marginTop: 16 }}
                disabled={availabilityLoading || Boolean(availabilityError)}
              >
                Continue to payment
              </Button>
            }
          />
        </aside>
      </form>
    </div>
  );
}
