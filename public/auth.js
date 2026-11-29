

document.addEventListener('DOMContentLoaded', () => {

    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');
    const formMessage = document.getElementById('formMessage');

    // Show and hide passwords
    document.querySelectorAll('.password-toggle').forEach(button => {
        button.addEventListener('click', () => {
            const input = button.parentElement.querySelector('input');
            const isHidden = input.type === 'password';

            input.type = isHidden ? 'text' : 'password';
            button.textContent = isHidden ? 'Hide' : 'Show';

            button.setAttribute(
                'aria-label',
                isHidden ? 'Hide password' : 'Show password'
            );
        });
    });

    function showMessage(message, type = 'error') {
        formMessage.textContent = message;
        formMessage.className = `form-message ${type}`;
        formMessage.hidden = false;
    }

    function clearMessage() {
        formMessage.hidden = true;
        formMessage.textContent = '';
    }

    function setLoading(form, loading, originalText) {
        const button = form.querySelector('button[type="submit"]');

        button.disabled = loading;
        button.textContent = loading
            ? 'Please wait...'
            : originalText;
    }

    async function sendRequest(url, body) {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            credentials: 'same-origin',
            body: JSON.stringify(body)
        });

        let result;

        try {
            result = await response.json();
        } catch {
            throw new Error(
                'This feature is currently unavailable. Please try again later.'
            );
        }

        if (!response.ok || result.success === false) {
            const error = new Error(
                result.message || 'Something went wrong. Please try again.'
            );

            error.field = result.field;
            error.status = response.status;

            throw error;
        }

        return result;
    }

    function getRedirect() {
        const params = new URLSearchParams(window.location.search);
        const redirect = params.get('redirect');

        if (redirect) {
            try {
                const target = new URL(
                    redirect,
                    window.location.origin
                );

                const allowedPages = [
                    '/booking.html',
                    '/browse.html',
                    '/stylist.html',
                    '/dashboard.html'
                ];

                if (
                    target.origin === window.location.origin &&
                    allowedPages.includes(target.pathname)
                ) {
                    return target.pathname + target.search;
                }

            } catch {
                // Use default destination.
            }
        }

        return 'dashboard.html';
    }

    // Login
    if (loginForm) {

        loginForm.addEventListener('submit', async event => {
            event.preventDefault();
            clearMessage();

            const email = document
                .getElementById('email')
                .value.trim()
                .toLowerCase();

            const password = document
                .getElementById('password')
                .value;

            if (!email || !password) {
                showMessage(
                    'Please enter your email and password.'
                );
                return;
            }

            setLoading(loginForm, true, 'Log In');

            try {
                const result = await sendRequest('/api/auth/login', {
                    email,
                    password
                });

                const user =
                    result.data?.user ||
                    result.user ||
                    result.data;

                showMessage('Login successful!', 'success');

                if (user?.role?.toLowerCase() === 'admin') {
                    window.location.href = 'admin.html';
                } else {
                    window.location.href = getRedirect();
                }

            } catch (error) {
                showMessage(error.message);
            } finally {
                setLoading(loginForm, false, 'Log In');
            }
        });
    }

    // Registration
    if (registerForm) {

        const fullNameInput =
            document.getElementById('fullName');

        const emailInput =
            document.getElementById('email');

        const phoneInput =
            document.getElementById('phone');

        const passwordInput =
            document.getElementById('password');

        const confirmPasswordInput =
            document.getElementById('confirmPassword');

        const submitButton =
            document.getElementById('registerSubmit');

        const submitHint =
            document.getElementById('submitHint');

        const confirmSuccess =
            document.getElementById('confirmPasswordSuccess');

        const inputs = [
            fullNameInput,
            emailInput,
            phoneInput,
            passwordInput,
            confirmPasswordInput
        ];

        const touched = new Set();
        const serverErrors = {};

        let submitting = false;
        let registrationComplete = false;

        // Normalize phone numbers before sending to backend.
        // Canadian numbers are stored with the +1 country code.
        function normalizePhone(value) {

            const raw = value.trim();

            if (!/^\+?[\d\s().-]+$/.test(raw)) {
                return null;
            }

            const digits = raw.replace(/\D/g, '');

            if (raw.startsWith('+')) {
                if (!/^[1-9]\d{9,14}$/.test(digits)) {
                    return null;
                }

                if (digits.startsWith('1')) {
                    if (!/^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
                        return null;
                    }
                }

                return '+' + digits;
            }

            if (/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
                return '+1' + digits;
            }

            if (/^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
                return '+' + digits;
            }

            return null;
        }

        function setFieldState(input, errorMessage, showFeedback) {

            const errorElement = document.getElementById(
                input.id + 'Error'
            );

            input.classList.remove(
                'input-valid',
                'input-invalid'
            );

            if (errorElement) {
                errorElement.hidden = true;
                errorElement.textContent = '';
            }

            if (!showFeedback) {
                input.removeAttribute('aria-invalid');
                return;
            }

            if (errorMessage) {

                input.classList.add('input-invalid');
                input.setAttribute('aria-invalid', 'true');

                if (errorElement) {
                    errorElement.textContent = errorMessage;
                    errorElement.hidden = false;
                }

            } else {

                input.classList.add('input-valid');
                input.setAttribute('aria-invalid', 'false');
            }
        }

        function getPasswordRequirements(password) {
            return {
                reqLength: password.length >= 8,
                reqUppercase: /[A-Z]/.test(password),
                reqLowercase: /[a-z]/.test(password),
                reqNumber: /[0-9]/.test(password),
                reqSpecial: /[^A-Za-z0-9\s]/.test(password)
            };
        }

        function updatePasswordChecklist(requirements) {

            Object.entries(requirements).forEach(([id, met]) => {

                const item = document.getElementById(id);

                if (!item) {
                    return;
                }

                item.classList.toggle('met', met);

                const icon = item.querySelector(
                    '.requirement-icon'
                );

                if (icon) {
                    icon.textContent = met ? '✓' : '✕';
                }
            });
        }

        function validateRegistration(showAll = false) {

            const fullName = fullNameInput.value.trim();

            const email = emailInput.value
                .trim()
                .toLowerCase();

            const phone = normalizePhone(phoneInput.value);

            const password = passwordInput.value;

            const confirmPassword =
                confirmPasswordInput.value;

            const errors = {};

            // Full name validation
            if (!fullName) {
                errors.fullName =
                    'Please enter your full name.';
            } else if (
                !/\S+\s+\S+/.test(fullName) ||
                fullName.length > 100 ||
                /\d/.test(fullName)
            ) {
                errors.fullName =
                    'Please enter a valid first and last name.';
            }

            // Email validation
            const emailPattern =
                /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)*\.[A-Za-z]{2,}$/;

            if (!email) {
                errors.email =
                    'Please enter your email address.';
            } else if (
                !emailPattern.test(email) ||
                !emailInput.validity.valid ||
                email.length > 254
            ) {
                errors.email =
                    'Enter a valid email address, such as name@example.com.';
            }

            // Phone validation
            if (!phoneInput.value.trim()) {
                errors.phone =
                    'Please enter your phone number.';
            } else if (!phone) {
                errors.phone =
                    'Enter a valid 10-digit Canadian number or an international number beginning with +.';
            }

            // Password strength
            const requirements =
                getPasswordRequirements(password);

            updatePasswordChecklist(requirements);

            const meetsRequirements =
                Object.values(requirements).every(Boolean);

            if (!password) {
                errors.password =
                    'Please create a password.';
            } else if (!meetsRequirements) {
                errors.password =
                    'Your password must meet all the requirements above.';
            } else if (
                new TextEncoder().encode(password).length > 72
            ) {
                errors.password =
                    'Your password is too long.';
            }

            // Password confirmation
            if (!confirmPassword) {
                errors.confirmPassword =
                    'Please confirm your password.';
            } else if (password !== confirmPassword) {
                errors.confirmPassword =
                    'Passwords do not match.';
            }

            // Keep duplicate-account errors until the
            // affected field is changed.
            Object.entries(serverErrors).forEach(
                ([field, message]) => {
                    errors[field] = message;
                }
            );

            inputs.forEach(input => {

                const showFeedback =
                    showAll ||
                    touched.has(input.id) ||
                    Boolean(serverErrors[input.id]);

                setFieldState(
                    input,
                    errors[input.id],
                    showFeedback
                );
            });

            confirmSuccess.hidden = !(
                confirmPassword.length > 0 &&
                password === confirmPassword
            );

            const isValid = Object.keys(errors).length === 0;

            submitButton.disabled =
                !isValid ||
                submitting ||
                registrationComplete;

            submitHint.hidden =
                isValid || registrationComplete;

            return {
                isValid,
                fullName,
                email,
                phone,
                password,
                confirmPassword
            };
        }

        // Live validation
        inputs.forEach(input => {

            input.addEventListener('input', () => {

                touched.add(input.id);

                delete serverErrors[input.id];

                clearMessage();

                validateRegistration();
            });

            input.addEventListener('blur', () => {

                touched.add(input.id);

                validateRegistration();
            });

            input.addEventListener('change', () => {

                touched.add(input.id);

                delete serverErrors[input.id];

                validateRegistration();
            });
        });

        // Validate initial state
        validateRegistration();

        window.addEventListener('pageshow', () => {
            validateRegistration();
        });

        // Submit registration
        registerForm.addEventListener('submit', async event => {

            event.preventDefault();

            if (submitting || registrationComplete) {
                return;
            }

            clearMessage();

            const data = validateRegistration(true);

            if (!data.isValid) {
                return;
            }

            submitting = true;

            setLoading(
                registerForm,
                true,
                'Create Account'
            );

            // Prevent changes while registration is processing.
            inputs.forEach(input => {
                input.disabled = true;
            });

            try {

                await sendRequest('/api/auth/register', {
                    full_name: data.fullName,
                    email: data.email,
                    phone: data.phone,
                    password: data.password,
                    confirm_password: data.confirmPassword
                });

                registrationComplete = true;

                showMessage(
                    'Account created successfully! Redirecting to login...',
                    'success'
                );

                setTimeout(() => {

                    const params = new URLSearchParams(
                        window.location.search
                    );

                    const redirect = params.get('redirect');

                    window.location.href = redirect
                        ? `login.html?redirect=${encodeURIComponent(redirect)}`
                        : 'login.html';

                }, 1000);

            } catch (error) {

                const fieldMap = {
                    full_name: 'fullName',
                    email: 'email',
                    phone: 'phone',
                    password: 'password',
                    confirm_password: 'confirmPassword'
                };

                const fieldId = fieldMap[error.field];

                if (fieldId) {

                    serverErrors[fieldId] = error.message;

                    touched.add(fieldId);

                } else {

                    showMessage(error.message);
                }

            } finally {

                submitting = false;

                if (!registrationComplete) {

                    inputs.forEach(input => {
                        input.disabled = false;
                    });
                }

                submitButton.textContent = registrationComplete
                    ? 'Account Created'
                    : 'Create Account';

                validateRegistration();
            }
        });
    }

    // Preserve booking destination between login and registration.
    const redirect = new URLSearchParams(
        window.location.search
    ).get('redirect');

    if (redirect) {

        const switchLink =
            document.querySelector('.auth-switch a');

        if (switchLink) {

            const destination =
                switchLink.getAttribute('href');

            switchLink.href =
                `${destination}?redirect=${encodeURIComponent(redirect)}`;
        }
    }

});
