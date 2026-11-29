document.addEventListener('DOMContentLoaded', () => {

    const $ = id => document.getElementById(id);

    let appointments = [];
    let selectedAppointment = null;
    let availableSlots = [];
    let rescheduleRequest = 0;

    async function request(url, options = {}) {

        const response = await fetch(url, {
            credentials: 'same-origin',
            ...options
        });

        let result;

        try {
            result = await response.json();
        } catch {
            const error = new Error(
                'This feature is currently unavailable.'
            );

            error.status = response.status;
            throw error;
        }

        if (!response.ok || result.success === false) {
            const error = new Error(
                result.message || 'Unable to complete the request.'
            );

            error.status = response.status;
            throw error;
        }

        return result.data ?? result;
    }

    function send(url, method, body) {
        return request(url, {
            method,
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
    }

    function handleAuthError(error) {

        if (error.status === 401) {
            window.location.href =
                'login.html?redirect=%2Fdashboard.html';

            return true;
        }

        return false;
    }

    function element(tag, className, text) {

        const node = document.createElement(tag);

        if (className) node.className = className;

        if (text !== undefined) node.textContent = text;

        return node;
    }

    function showMessage(message, type = 'success') {

        $('dashboardMessage').textContent = message;

        $('dashboardMessage').className =
            `dashboard-message ${type}`;

        $('dashboardMessage').hidden = false;
    }

    function statusOf(appointment) {

        return String(
            appointment.status ??
            appointment.appointment_status ??
            ''
        ).toLowerCase();
    }

    function isUpcoming(appointment) {

        return [
            'pending',
            'requested',
            'confirmed',
            'scheduled',
            'booked'
        ].includes(statusOf(appointment));
    }

    function isCancelled(appointment) {

        return ['cancelled', 'canceled'].includes(
            statusOf(appointment)
        );
    }

    function canManageAppointment(appointment) {

        const status = statusOf(appointment);

        const appointmentTime = new Date(
            `${appointment.appointment_date}T${appointment.start_time}`
        );

        return (
            ['confirmed', 'scheduled', 'booked'].includes(status) &&
            appointmentTime.getTime() > Date.now()
        );
    }

    function formatDate(value) {

        const match = String(value ?? '')
            .match(/\d{4}-\d{2}-\d{2}/);

        if (!match) return '—';

        return new Date(`${match[0]}T12:00:00`)
            .toLocaleDateString('en-CA', {
                month: 'short',
                day: 'numeric',
                year: 'numeric'
            });
    }

    function formatTime(value) {

        const match = String(value ?? '')
            .match(/(\d{2}):(\d{2})/);

        if (!match) return '—';

        const hour = Number(match[1]);

        return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? 'PM' : 'AM'}`;
    }

    function money(value) {

        if (
            value === null ||
            value === undefined ||
            value === ''
        ) {
            return '—';
        }

        const amount = Number(value);

        return Number.isFinite(amount)
            ? `$${amount.toFixed(2)}`
            : '—';
    }

    function appointmentId(appointment) {

        return appointment.appointment_id ??
            appointment.id;
    }

    function detail(label, value) {

        const container = element(
            'div',
            'appointment-detail'
        );

        container.append(
            element('span', '', label),
            element('strong', '', value)
        );

        return container;
    }

    function actionButton(label, className, callback) {

        const button = element(
            'button',
            className,
            label
        );

        button.type = 'button';

        button.addEventListener('click', callback);

        return button;
    }

    // ==========================================
    // PAYMENT AND REFUND DISPLAY
    // ==========================================

    function paymentMethodLabel(appointment) {

        const method = String(
            appointment.payment_method ?? ''
        ).toLowerCase();

        if (method === 'card') return 'Card';

        if (method === 'cash') return 'Cash';

        return 'Not recorded';
    }

    function refundStatusOf(appointment) {

        return String(
            appointment.refund_status ?? 'not_applicable'
        ).toLowerCase();
    }

    function paymentStatusLabel(appointment) {

        const paymentStatus = String(
            appointment.payment_status ?? ''
        ).toLowerCase();

        const refundStatus = refundStatusOf(appointment);

        const total = Number(appointment.price ?? 0);
        const paid = Number(appointment.amount_paid ?? 0);
        const deposit = Number(appointment.deposit_paid ?? 0);
        const refunded = Number(appointment.refund_amount ?? 0);
        const remaining = Number(appointment.remaining_balance ?? 0);

        // Cancelled appointments
        if (isCancelled(appointment)) {

            if (refundStatus === 'pending') {
                return 'Refund pending';
            }

            if (refundStatus === 'failed') {
                return 'Refund requires review';
            }

            if (
                refundStatus === 'succeeded' &&
                refunded > 0
            ) {

                if (deposit > 0 && refunded >= deposit) {
                    return 'Deposit fully refunded';
                }

                return 'Partially refunded';
            }

            if (deposit > 0 && paid > 0) {
                return 'Cancelled - Deposit retained';
            }

            if (paid > 0) {
                return 'Cancelled - Payment recorded';
            }

            return 'Cancelled - No payment';
        }

        // Active appointments
        if (paymentStatus === 'failed') {
            return 'Payment unsuccessful';
        }

        if (
            Number.isFinite(total) &&
            total > 0 &&
            paid >= total &&
            remaining === 0
        ) {
            return 'Fully paid';
        }

        if (deposit > 0 && paid > 0) {
            return 'Deposit paid';
        }

        if (paid > 0) {
            return 'Partially paid';
        }

        if (statusOf(appointment) === 'requested') {
            return 'Awaiting deposit payment';
        }

        if (paymentStatus === 'pending') {
            return 'Payment pending';
        }

        if (paymentStatus === 'succeeded') {
            return 'Payment recorded';
        }

        return 'Not recorded';
    }

    function appointmentStatusLabel(appointment) {

        const status = statusOf(appointment);

        if (status === 'requested') {
            return 'Awaiting payment';
        }

        if (status === 'confirmed') {
            return 'Confirmed';
        }

        if (isCancelled(appointment)) {
            return 'Cancelled';
        }

        if (status === 'completed') {
            return 'Completed';
        }

        return status || 'Unknown';
    }

    // Display refund information on cancelled appointments
    function createRefundNotice(appointment) {

        if (!isCancelled(appointment)) {
            return null;
        }

        const refundStatus = refundStatusOf(appointment);

        const refunded = Number(
            appointment.refund_amount ?? 0
        );

        const requested = Number(
            appointment.refund_requested_amount ?? 0
        );

        const deposit = Number(
            appointment.deposit_paid ?? 0
        );

        const paid = Number(
            appointment.amount_paid ?? 0
        );

        const notice = element(
            'div',
            'refund-notice'
        );

        notice.style.padding = '12px';
        notice.style.margin = '12px 0';
        notice.style.borderRadius = '8px';
        notice.style.fontSize = '14px';

        if (
            refundStatus === 'succeeded' &&
            refunded > 0
        ) {

            notice.style.backgroundColor = '#dcfce7';
            notice.style.color = '#166534';

            notice.textContent =
                `${money(refunded)} has been refunded through Stripe. Your bank may take additional time to display the refund.`;

            return notice;
        }

        if (refundStatus === 'pending') {

            notice.style.backgroundColor = '#fef3c7';
            notice.style.color = '#92400e';

            notice.textContent =
                `Your refund of ${money(requested)} is being processed.`;

            return notice;
        }

        if (refundStatus === 'failed') {

            notice.style.backgroundColor = '#fee2e2';
            notice.style.color = '#991b1b';

            notice.textContent =
                'Your refund requires review. Please contact StyleSlot support.';

            return notice;
        }

        if (deposit > 0 && paid > 0) {

            notice.style.backgroundColor = '#fef3c7';
            notice.style.color = '#92400e';

            notice.textContent =
                'Your deposit has been retained. Under the cancellation policy, eligible Stripe deposits are refundable when an appointment is cancelled at least 24 hours before its scheduled start time.';

            return notice;
        }

        return null;
    }

    // ==========================================
    // PAYMENT PROGRESS
    // ==========================================

    function createPaymentProgress(appointment) {

        const total = Number(appointment.price);
        const paid = Number(appointment.amount_paid);

        if (
            isCancelled(appointment) ||
            !Number.isFinite(total) ||
            !Number.isFinite(paid) ||
            total <= 0
        ) {
            return null;
        }

        const percentage = Math.min(
            100,
            Math.max(
                0,
                Math.round((paid / total) * 100)
            )
        );

        const container = element(
            'div',
            'payment-progress-container'
        );

        container.style.margin = '15px 0';

        const progress = element(
            'div',
            'payment-progress-track'
        );

        progress.style.height = '8px';
        progress.style.backgroundColor = '#e5e7eb';
        progress.style.borderRadius = '10px';
        progress.style.overflow = 'hidden';

        progress.setAttribute('role', 'progressbar');
        progress.setAttribute('aria-label', 'Payment progress');
        progress.setAttribute('aria-valuemin', '0');
        progress.setAttribute('aria-valuemax', '100');

        progress.setAttribute(
            'aria-valuenow',
            String(percentage)
        );

        const fill = element(
            'div',
            'payment-progress-fill'
        );

        fill.style.height = '100%';
        fill.style.width = `${percentage}%`;
        fill.style.backgroundColor = '#16a34a';
        fill.style.borderRadius = '10px';

        progress.appendChild(fill);

        const label = element(
            'p',
            'payment-progress-label',
            `${percentage}% paid`
        );

        label.style.fontSize = '13px';
        label.style.marginTop = '6px';

        container.append(progress, label);

        return container;
    }

    // ==========================================
    // RENDER APPOINTMENTS
    // ==========================================

    function renderAppointments() {

        $('totalCount').textContent =
            appointments.length;

        $('upcomingCount').textContent =
            appointments.filter(isUpcoming).length;

        $('completedCount').textContent =
            appointments.filter(a =>
                statusOf(a) === 'completed'
            ).length;

        $('cancelledCount').textContent =
            appointments.filter(isCancelled).length;

        const filter = $('statusFilter').value;

        const filtered = appointments.filter(appointment => {

            if (filter === 'all') return true;

            if (filter === 'upcoming') {
                return isUpcoming(appointment);
            }

            if (filter === 'cancelled') {
                return isCancelled(appointment);
            }

            return statusOf(appointment) === filter;
        });

        $('appointmentsList').replaceChildren();

        $('emptyState').hidden = filtered.length > 0;

        filtered.forEach(appointment => {

            const card = element(
                'article',
                'appointment-card'
            );

            const top = element(
                'div',
                'appointment-top'
            );

            const title = element('div');

            title.append(

                element(
                    'h3',
                    '',
                    appointment.service_name ??
                    'Appointment'
                ),

                element(
                    'p',
                    '',
                    `${appointment.stylist_name ?? 'Stylist'} · ${appointment.salon_name ?? 'Independent stylist'}`
                )
            );

            const status = statusOf(appointment);

            const statusClass = isCancelled(appointment)
                ? 'cancelled'
                : status === 'completed'
                    ? 'completed'
                    : '';

            top.append(

                title,

                element(
                    'span',
                    `appointment-status ${statusClass}`,
                    appointmentStatusLabel(appointment)
                )
            );

            const details = element(
                'div',
                'appointment-details'
            );

            details.append(

                detail(
                    'Date',
                    formatDate(
                        appointment.appointment_date ??
                        appointment.start_time
                    )
                ),

                detail(
                    'Time',
                    formatTime(appointment.start_time)
                ),

                detail(
                    'Total Price',
                    money(
                        appointment.price ??
                        appointment.total_amount ??
                        appointment.amount
                    )
                ),

                detail(
                    'Deposit Paid',
                    money(appointment.deposit_paid)
                )
            );

            // Display successful refunds separately
            if (isCancelled(appointment)) {

                details.append(
                    detail(
                        'Amount Refunded',
                        money(appointment.refund_amount ?? 0)
                    )
                );

                if (
                    ['pending', 'failed'].includes(
                        refundStatusOf(appointment)
                    )
                ) {

                    details.append(
                        detail(
                            'Refund Requested',
                            money(
                                appointment.refund_requested_amount ?? 0
                            )
                        )
                    );
                }
            }

            details.append(

                detail(
                    isCancelled(appointment)
                        ? 'Net Amount Paid'
                        : 'Amount Paid',

                    money(appointment.amount_paid)
                ),

                detail(
                    'Remaining Balance',
                    money(appointment.remaining_balance)
                ),

                detail(
                    'Payment Method',
                    paymentMethodLabel(appointment)
                ),

                detail(
                    'Payment Status',
                    paymentStatusLabel(appointment)
                )
            );

            const paymentProgress =
                createPaymentProgress(appointment);

            const refundNotice =
                createRefundNotice(appointment);

            const actions = element(
                'div',
                'appointment-actions'
            );

            if (canManageAppointment(appointment)) {

                actions.append(

                    actionButton(
                        'Reschedule',
                        'btn btn-outline',
                        () => openReschedule(appointment)
                    ),

                    actionButton(
                        'Cancel Appointment',
                        'cancel-button',
                        () => cancelAppointment(appointment)
                    )
                );
            }

            if (status === 'requested') {

                actions.append(
                    element(
                        'p',
                        '',
                        'Your appointment is awaiting deposit payment confirmation.'
                    )
                );
            }

            const reviewed =
                appointment.has_review === true ||
                Number(appointment.has_review) === 1;

            if (status === 'completed' && !reviewed) {

                actions.append(
                    actionButton(
                        'Leave a Review',
                        'btn btn-primary',
                        () => openReview(appointment)
                    )
                );
            }

            if (status === 'completed' && reviewed) {

                actions.append(
                    element(
                        'p',
                        '',
                        'Review submitted'
                    )
                );
            }

            card.append(top, details);

            if (paymentProgress) {
                card.appendChild(paymentProgress);
            }

            if (refundNotice) {
                card.appendChild(refundNotice);
            }

            card.appendChild(actions);

            $('appointmentsList').appendChild(card);
        });
    }

    // ==========================================
    // LOAD APPOINTMENTS
    // ==========================================

    async function loadAppointments() {

        const result = await request(
            '/api/appointments'
        );

        appointments = Array.isArray(result)
            ? result
            : result.appointments ?? [];

        renderAppointments();
    }

    // ==========================================
    // STRIPE RETURN MESSAGES
    // ==========================================

    function handlePaymentReturn() {

        const params = new URLSearchParams(
            window.location.search
        );

        const payment = params.get('payment');

        if (payment === 'success') {

            showMessage(
                'You have returned from Stripe Checkout. Check your appointment below for payment confirmation.'
            );

        } else if (payment === 'cancelled') {

            showMessage(
                'Checkout was not completed. Any unpaid reservation remains held until its checkout session expires.',
                'error'
            );
        }

        if (payment) {

            const url = new URL(window.location.href);

            url.searchParams.delete('payment');
            url.searchParams.delete('session_id');

            window.history.replaceState(
                {},
                '',
                url.pathname + url.search + url.hash
            );
        }
    }

    // ==========================================
    // INITIALIZE DASHBOARD
    // ==========================================

    async function initialize() {

        $('loadingState').hidden = false;
        $('errorState').hidden = true;
        $('dashboardContent').hidden = true;

        try {

            const result = await request(
                '/api/auth/me'
            );

            const user = result.user ?? result;

            if (!user?.user_id) {

                window.location.href =
                    'login.html?redirect=%2Fdashboard.html';

                return;
            }

            if (
                String(user.role).toLowerCase() === 'admin'
            ) {

                window.location.href = 'admin.html';

                return;
            }

            $('customerName').textContent =
                (user.full_name ?? user.name ?? 'Customer')
                    .split(' ')[0];

            await loadAppointments();

            $('dashboardContent').hidden = false;

            handlePaymentReturn();

        } catch (error) {

            if (handleAuthError(error)) return;

            $('errorState').hidden = false;

            $('errorText').textContent =
                error.message;

        } finally {

            $('loadingState').hidden = true;
        }
    }

    // ==========================================
    // CANCEL APPOINTMENT AND STRIPE REFUND
    // ==========================================

    async function cancelAppointment(appointment) {

        const deposit = Number(
            appointment.deposit_paid ?? 0
        );

        const paid = Number(
            appointment.amount_paid ?? 0
        );

        let confirmation =
            'Are you sure you want to cancel this appointment?';

        if (deposit > 0) {

            confirmation +=
                `\n\nDeposit paid: ${money(deposit)}` +
                '\n\nCancellation policy:' +
                '\nEligible Stripe deposits are fully refundable when cancelled at least 24 hours before the appointment.' +
                '\nCancellations made less than 24 hours before the appointment are non-refundable.' +
                '\n\nThe server will determine your refund eligibility.';

        } else if (paid > 0) {

            confirmation +=
                '\n\nOther recorded payments are not automatically refunded.';
        }

        if (!window.confirm(confirmation)) return;

        try {

            const result = await request(
                `/api/appointments/${appointmentId(appointment)}`,
                {
                    method: 'DELETE'
                }
            );

            let message =
                result.message ||
                'Appointment cancelled successfully.';

            const refundStatus = String(
                result.refund_status ?? ''
            ).toLowerCase();

            const refundAmount = Number(
                result.refund_amount ?? 0
            );

            if (refundStatus === 'succeeded') {

                message =
                    `Appointment cancelled successfully. Your deposit of ${money(refundAmount)} has been refunded through Stripe.`;

            } else if (refundStatus === 'pending') {

                message =
                    `Appointment cancelled. Your refund of ${money(refundAmount)} is being processed.`;

            } else if (refundStatus === 'failed') {

                message =
                    'Appointment cancelled, but your refund requires review.';

            } else if (
                refundStatus === 'not_applicable' &&
                deposit > 0
            ) {

                message =
                    'Appointment cancelled. No automatic deposit refund was issued.';
            }

            try {

                await loadAppointments();

            } catch (refreshError) {

                if (handleAuthError(refreshError)) return;

                showMessage(
                    message +
                    ' Please refresh the dashboard to view the updated appointment.',
                    refundStatus === 'failed'
                        ? 'error'
                        : 'success'
                );

                return;
            }

            showMessage(
                message,
                refundStatus === 'failed'
                    ? 'error'
                    : 'success'
            );

        } catch (error) {

            if (!handleAuthError(error)) {

                showMessage(
                    error.message,
                    'error'
                );
            }
        }
    }

    // ==========================================
    // RESCHEDULE APPOINTMENT
    // ==========================================

    function resetSelect(select, placeholder) {

        select.replaceChildren();

        const option = element(
            'option',
            '',
            placeholder
        );

        option.value = '';

        select.appendChild(option);
    }

    function addOption(select, value, label) {

        const option = element(
            'option',
            '',
            label
        );

        option.value = value;

        select.appendChild(option);
    }

    function populateTimes() {

        resetSelect(
            $('newTime'),
            'Select a time'
        );

        availableSlots

            .filter(slot =>
                slot.date === $('newDate').value
            )

            .forEach(slot => {

                addOption(
                    $('newTime'),
                    slot.key,
                    formatTime(slot.time)
                );
            });

        $('rescheduleButton').disabled = true;
    }

    async function openReschedule(appointment) {

        selectedAppointment = appointment;

        const requestId = ++rescheduleRequest;

        availableSlots = [];

        resetSelect(
            $('newDate'),
            'Select a date'
        );

        resetSelect(
            $('newTime'),
            'Select a time'
        );

        $('rescheduleButton').disabled = true;

        $('rescheduleMessage').textContent =
            'Loading availability...';

        $('rescheduleModal').showModal();

        try {

            const result = await request(
                `/api/stylists/${appointment.stylist_id}/availability?service_id=${appointment.service_id}`
            );

            if (requestId !== rescheduleRequest) return;

            const slots = Array.isArray(result)
                ? result
                : result.availability ??
                  result.slots ??
                  [];

            availableSlots = slots

                .filter(slot =>
                    slot.is_available !== false
                )

                .map((slot, index) => {

                    const rawStart = String(
                        slot.start_time ??
                        slot.time ??
                        ''
                    );

                    const rawDate = String(
                        slot.date ??
                        slot.available_date ??
                        slot.availability_date ??
                        rawStart
                    );

                    return {

                        key: String(index),

                        slot_id:
                            slot.slot_id ??
                            slot.availability_id ??
                            slot.id ??
                            null,

                        date:
                            rawDate.match(
                                /\d{4}-\d{2}-\d{2}/
                            )?.[0],

                        time:
                            rawStart.match(
                                /\d{2}:\d{2}(?::\d{2})?/
                            )?.[0]
                    };
                })

                .filter(slot =>
                    slot.date && slot.time
                );

            const dates = [
                ...new Set(
                    availableSlots.map(
                        slot => slot.date
                    )
                )
            ].sort();

            dates.forEach(date => {

                addOption(
                    $('newDate'),
                    date,
                    formatDate(date)
                );
            });

            $('rescheduleMessage').textContent =
                dates.length
                    ? ''
                    : 'No available appointments found.';

        } catch (error) {

            if (requestId !== rescheduleRequest) return;

            if (!handleAuthError(error)) {

                $('rescheduleMessage').textContent =
                    error.message;
            }
        }
    }

    $('newDate').addEventListener(
        'change',
        populateTimes
    );

    $('newTime').addEventListener('change', () => {

        $('rescheduleButton').disabled =
            !$('newTime').value;
    });

    $('rescheduleForm').addEventListener(
        'submit',
        async event => {

            event.preventDefault();

            const slot = availableSlots.find(slot =>

                slot.key === $('newTime').value &&
                slot.date === $('newDate').value
            );

            if (!slot || !selectedAppointment) return;

            $('rescheduleButton').disabled = true;

            try {

                await send(
                    `/api/appointments/${appointmentId(selectedAppointment)}`,
                    'PUT',
                    {
                        slot_id: slot.slot_id,
                        appointment_date: slot.date,
                        start_time: slot.time
                    }
                );

                $('rescheduleModal').close();

                await loadAppointments();

                showMessage(
                    'Appointment rescheduled successfully.'
                );

            } catch (error) {

                if (!handleAuthError(error)) {

                    $('rescheduleMessage').textContent =
                        error.message;
                }

            } finally {

                $('rescheduleButton').disabled = false;
            }
        }
    );

    // ==========================================
    // CUSTOMER REVIEWS
    // ==========================================

    function openReview(appointment) {

        selectedAppointment = appointment;

        $('reviewForm').reset();

        $('reviewMessage').textContent = '';

        $('reviewModal').showModal();
    }

    $('reviewForm').addEventListener(
        'submit',
        async event => {

            event.preventDefault();

            const button = event.target.querySelector(
                'button[type="submit"]'
            );

            const rating = Number(
                $('rating').value
            );

            const comment =
                $('reviewComment').value.trim();

            if (
                !selectedAppointment ||
                rating < 1 ||
                rating > 5 ||
                !comment
            ) {

                $('reviewMessage').textContent =
                    'Please provide a rating and review.';

                return;
            }

            button.disabled = true;

            try {

                await send(
                    '/api/reviews',
                    'POST',
                    {
                        appointment_id:
                            appointmentId(
                                selectedAppointment
                            ),

                        rating,
                        comment
                    }
                );

                $('reviewModal').close();

                await loadAppointments();

                showMessage(
                    'Your review has been submitted.'
                );

            } catch (error) {

                if (!handleAuthError(error)) {

                    $('reviewMessage').textContent =
                        error.message;
                }

            } finally {

                button.disabled = false;
            }
        }
    );

    // ==========================================
    // MODAL CONTROLS
    // ==========================================

    document.querySelectorAll(
        '.close-modal'
    ).forEach(button => {

        button.addEventListener('click', () => {

            button.closest('dialog').close();
        });
    });

    $('rescheduleModal').addEventListener(
        'close',
        () => {

            rescheduleRequest++;
        }
    );

    // ==========================================
    // LOGOUT
    // ==========================================

    $('logoutButton').addEventListener(
        'click',
        async () => {

            try {

                await request(
                    '/api/auth/logout',
                    {
                        method: 'POST'
                    }
                );

                window.location.href = 'login.html';

            } catch (error) {

                window.alert(error.message);
            }
        }
    );

    // ==========================================
    // FILTERS AND INITIALIZATION
    // ==========================================

    $('statusFilter').addEventListener(
        'change',
        renderAppointments
    );

    $('retryButton').addEventListener(
        'click',
        initialize
    );

    initialize();
});