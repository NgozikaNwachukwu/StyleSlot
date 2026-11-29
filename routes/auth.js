
const express = require('express');
const bcrypt = require('bcryptjs');
const { body, validationResult } = require('express-validator');
const db = require('../db/connection');

const router = express.Router();

// Format database user for the frontend
function formatUser(user) {
    return {
        user_id: user.User_id,
        full_name: `${user.First_name} ${user.Last_name}`.trim(),
        email: user.Email,
        role: user.Role === 'client' ? 'user' : user.Role
    };
}

// Normalize phone numbers
function normalizePhone(value) {

    if (typeof value !== 'string') {
        return null;
    }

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

// Handle validation errors
function validateRequest(req, res, next) {

    const errors = validationResult(req);

    if (!errors.isEmpty()) {

        const error = errors.array()[0];

        return res.status(400).json({
            success: false,
            field: error.path || error.param,
            message: error.msg
        });
    }

    next();
}

// Check for existing email or phone number
async function findDuplicateAccount(email, phone) {

    const [existingEmails] = await db.query(
        `SELECT User_id
         FROM USER_ACCOUNT
         WHERE LOWER(Email) = ?
         LIMIT 1`,
        [email]
    );

    if (existingEmails.length > 0) {
        return {
            field: 'email',
            message: 'An account with this email already exists.'
        };
    }

    // Also recognize existing phone numbers that may
    // have been stored using older formatting.
    const [existingPhones] = await db.query(
        `SELECT Phone
         FROM USER_ACCOUNT
         WHERE Phone IS NOT NULL`
    );

    const phoneExists = existingPhones.some(user => {
        return normalizePhone(user.Phone) === phone;
    });

    if (phoneExists) {
        return {
            field: 'phone',
            message: 'This phone number is already linked to an existing account.'
        };
    }

    return null;
}


// POST /api/auth/register
router.post('/register', [

    body('full_name')
        .isString()
        .withMessage('Please enter your full name.')
        .bail()
        .trim()
        .isLength({ min: 2, max: 100 })
        .withMessage('Please enter a valid full name.')
        .bail()
        .matches(/\S+\s+\S+/)
        .withMessage('Please enter your first and last name.')
        .bail()
        .custom(value => !/\d/.test(value))
        .withMessage('Your name must not contain numbers.'),

    body('email')
        .isString()
        .withMessage('Please enter your email address.')
        .bail()
        .trim()
        .isLength({ max: 254 })
        .withMessage('Your email address is too long.')
        .bail()
        .isEmail()
        .withMessage(
            'Enter a valid email address, such as name@example.com.'
        )
        .bail()
        .customSanitizer(value => value.toLowerCase()),

    body('phone')
        .isString()
        .withMessage('Please enter your phone number.')
        .bail()
        .trim()
        .custom(value => normalizePhone(value) !== null)
        .withMessage(
            'Enter a valid 10-digit Canadian number or an international number beginning with +.'
        )
        .bail()
        .customSanitizer(value => normalizePhone(value)),

    body('password')
        .isString()
        .withMessage('Please create a password.')
        .bail()
        .isLength({ min: 8 })
        .withMessage(
            'Password must contain at least 8 characters.'
        )
        .bail()
        .matches(/[A-Z]/)
        .withMessage(
            'Password must contain at least one uppercase letter.'
        )
        .bail()
        .matches(/[a-z]/)
        .withMessage(
            'Password must contain at least one lowercase letter.'
        )
        .bail()
        .matches(/[0-9]/)
        .withMessage(
            'Password must contain at least one number.'
        )
        .bail()
        .matches(/[^A-Za-z0-9\s]/)
        .withMessage(
            'Password must contain at least one special character.'
        )
        .bail()
        .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
        .withMessage('Password is too long.'),

    body('confirm_password')
        .isString()
        .withMessage('Please confirm your password.')
        .bail()
        .notEmpty()
        .withMessage('Please confirm your password.')
        .bail()
        .custom((value, { req }) => value === req.body.password)
        .withMessage('Passwords do not match.'),

    validateRequest

], async (req, res) => {

    let connection;
    let transactionStarted = false;

    try {

        const {
            full_name,
            email,
            phone,
            password
        } = req.body;

        const nameParts = full_name.trim().split(/\s+/);
        const firstName = nameParts.shift();
        const lastName = nameParts.join(' ');

        // Check email and phone uniqueness
        const duplicate = await findDuplicateAccount(
            email,
            phone
        );

        if (duplicate) {
            return res.status(409).json({
                success: false,
                field: duplicate.field,
                message: duplicate.message
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        connection = await db.getConnection();

        await connection.beginTransaction();

        transactionStarted = true;

        const [result] = await connection.query(
            `INSERT INTO USER_ACCOUNT
                (Email, Password_hash, First_name,
                 Last_name, Phone, Role)
             VALUES (?, ?, ?, ?, ?, 'client')`,
            [
                email,
                passwordHash,
                firstName,
                lastName,
                phone
            ]
        );

        // Create the corresponding client record
        await connection.query(
            'INSERT INTO CLIENT (Client_id) VALUES (?)',
            [result.insertId]
        );

        await connection.commit();

        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message: 'Account created successfully'
        });

    } catch (error) {

        if (connection && transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error(
                    'Registration rollback error:',
                    rollbackError.code
                );
            }
        }

        // Database uniqueness constraint protection
        if (error.code === 'ER_DUP_ENTRY') {

            const duplicateMessage =
                String(error.sqlMessage || error.message || '')
                    .toLowerCase();

            if (duplicateMessage.includes('phone')) {
                return res.status(409).json({
                    success: false,
                    field: 'phone',
                    message:
                        'This phone number is already linked to an existing account.'
                });
            }

            if (duplicateMessage.includes('email')) {
                return res.status(409).json({
                    success: false,
                    field: 'email',
                    message:
                        'An account with this email already exists.'
                });
            }

            return res.status(409).json({
                success: false,
                message:
                    'An account with these details already exists.'
            });
        }

        console.error('Registration error:', error.code);

        return res.status(500).json({
            success: false,
            message: 'Failed to create account'
        });

    } finally {

        if (connection) {
            connection.release();
        }
    }
});


// POST /api/auth/login
router.post('/login', [

    body('email')
        .isString()
        .bail()
        .trim()
        .isEmail()
        .withMessage('Please enter a valid email address')
        .bail()
        .customSanitizer(value => value.toLowerCase()),

    body('password')
        .isString()
        .bail()
        .notEmpty()
        .withMessage('Password is required')
        .bail()
        .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
        .withMessage('Password is too long'),

    validateRequest

], async (req, res) => {

    try {

        const { email, password } = req.body;

        const [users] = await db.query(
            `SELECT User_id, First_name, Last_name,
                    Email, Password_hash, Role
             FROM USER_ACCOUNT
             WHERE Email = ?`,
            [email]
        );

        if (users.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password'
            });
        }

        const user = users[0];

        const passwordMatches = await bcrypt.compare(
            password,
            user.Password_hash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password'
            });
        }

        // Regenerate session to prevent session fixation
        req.session.regenerate((error) => {

            if (error) {
                return res.status(500).json({
                    success: false,
                    message: 'Failed to create session'
                });
            }

            req.session.userId = user.User_id;

            req.session.save((error) => {

                if (error) {
                    return res.status(500).json({
                        success: false,
                        message: 'Failed to save session'
                    });
                }

                return res.json({
                    success: true,
                    data: {
                        user: formatUser(user)
                    }
                });
            });
        });

    } catch (error) {

        console.error('Login error:', error.code);

        return res.status(500).json({
            success: false,
            message: 'Failed to log in'
        });
    }
});


// GET /api/auth/me
router.get('/me', async (req, res) => {

    if (!req.session.userId) {
        return res.status(401).json({
            success: false,
            message: 'Not authenticated'
        });
    }

    try {

        const [users] = await db.query(
            `SELECT User_id, First_name,
                    Last_name, Email, Role
             FROM USER_ACCOUNT
             WHERE User_id = ?`,
            [req.session.userId]
        );

        if (users.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'User account not found'
            });
        }

        return res.json({
            success: true,
            data: {
                user: formatUser(users[0])
            }
        });

    } catch (error) {

        console.error('Current user error:', error.code);

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve current user'
        });
    }
});


// POST /api/auth/logout
router.post('/logout', (req, res) => {

    req.session.destroy((error) => {

        if (error) {
            return res.status(500).json({
                success: false,
                message: 'Failed to log out'
            });
        }

        res.clearCookie('styleslot.sid', {
            httpOnly: true,
            sameSite: 'lax',
            secure: process.env.NODE_ENV === 'production',
            path: '/'
        });

        return res.json({
            success: true,
            message: 'Logged out successfully'
        });
    });
});


module.exports = router;
