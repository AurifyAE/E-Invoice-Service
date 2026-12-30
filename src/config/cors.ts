const parseList = (value: string): string[] =>
    value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

const normalizeOrigin = (origin: string): string => origin.trim().replace(/\/+$/, '');

// "https://bullionpro.net/", ".bullionpro.net" or "bullionpro.net" all mean bullionpro.net.
const normalizeDomain = (domain: string): string =>
    domain
        .trim()
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/^\.+/, '');

/**
 * Decides which browser origins may call the service.
 *
 * - origins: exact origins (CORS_ORIGIN), e.g. "http://localhost:5173".
 * - domains: base domains (CORS_ALLOWED_DOMAINS), e.g. "bullionpro.net".
 */
export const createCorsOriginChecker = ({ origins = '', domains = '' }: { origins?: string; domains?: string }) => {
    const exactOrigins = new Set(parseList(origins).map(normalizeOrigin));
    const allowedDomains = parseList(domains).map(normalizeDomain).filter(Boolean);

    return (origin: string | undefined): boolean => {
        // Server-to-server calls (ERP backend, health checks) send no Origin header.
        if (!origin) return true;
        if (exactOrigins.has(normalizeOrigin(origin))) return true;
        if (!allowedDomains.length) return false;

        let url: URL;
        try {
            url = new URL(origin);
        } catch {
            return false;
        }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;

        const hostname = url.hostname.toLowerCase();
        return allowedDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
    };
};
