import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createCorsOriginChecker } from './config/cors.js';
import { env } from './config/env.js';
import { requestLogger } from './middleware/request-logger.js';
import routes from './routes/index.js';

const app = express();
const isAllowedOrigin = createCorsOriginChecker({
    origins: env.CORS_ORIGIN,
    domains: env.CORS_ALLOWED_DOMAINS,
});

app.disable('x-powered-by');
app.use(helmet({
    contentSecurityPolicy: env.NODE_ENV === 'production' ? undefined : false,
    crossOriginResourcePolicy: {
        policy: 'cross-origin',
    },
    referrerPolicy: {
        policy: 'no-referrer',
    },
}));
app.use(cors({
    // A refused origin gets no CORS headers, so the browser blocks the response.
    origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
}));
app.use(requestLogger);
app.use(express.json());

app.use('/api/v1', routes);

export default app;
