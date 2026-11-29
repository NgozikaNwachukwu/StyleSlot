document.addEventListener('DOMContentLoaded', () => {

    const navActions = document.querySelector('.nav-actions');

    const accountFooter = Array.from(
        document.querySelectorAll('.footer-links')
    ).find(section =>
        section.querySelector('h4')?.textContent.trim() === 'Your Account'
    );

    function createLink(text, href, className = '') {
        const link = document.createElement('a');

        link.textContent = text;
        link.href = href;
        link.className = className;

        return link;
    }

    async function logout(event) {
        event.preventDefault();

        try {
            const response = await fetch('/api/auth/logout', {
                method: 'POST',
                credentials: 'same-origin'
            });

            const result = await response.json();

            if (!response.ok || result.success === false) {
                throw new Error('Unable to log out.');
            }

            window.location.href = 'index.html';

        } catch (error) {
            alert(error.message);
        }
    }

    async function updateNavigation() {

        try {
            const response = await fetch('/api/auth/me', {
                credentials: 'same-origin',
                cache: 'no-store'
            });

            if (!response.ok) return;

            const result = await response.json();

            if (result.success === false) return;

            const data = result.data ?? result;
            const user = data.user ?? data;

            if (!user?.user_id && !user?.id) return;

            const isAdmin =
                String(user.role).toLowerCase() === 'admin';

            const dashboardUrl = isAdmin
                ? 'admin.html'
                : 'dashboard.html';

            const dashboardLabel = isAdmin
                ? 'Admin Dashboard'
                : 'My Account';

            if (navActions) {

                const accountLink = createLink(
                    dashboardLabel,
                    dashboardUrl,
                    'btn btn-primary'
                );

                const logoutLink = createLink(
                    'Log Out',
                    '#',
                    'btn btn-outline'
                );

                logoutLink.addEventListener('click', logout);

                navActions.replaceChildren(
                    accountLink,
                    logoutLink
                );
            }

            if (accountFooter) {

                const heading = document.createElement('h4');
                heading.textContent = 'Your Account';

                const accountLink = createLink(
                    dashboardLabel,
                    dashboardUrl
                );

                const logoutLink = createLink('Log Out', '#');

                logoutLink.addEventListener('click', logout);

                accountFooter.replaceChildren(
                    heading,
                    accountLink,
                    logoutLink
                );
            }

        } catch (error) {
            console.error('Unable to check login status:', error);
        }
    }

    updateNavigation();

    window.addEventListener('pageshow', event => {
        if (event.persisted) {
            window.location.reload();
        }
    });
});