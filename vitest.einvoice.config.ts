import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';

// The check of the e-invoices against the official rules (npm run test:einvoice). Not part of `npm test`: it needs Java
// and, the first time, the network.
export default defineConfig({ ...base, test: { ...base.test, include: ['tests/einvoice/**/*.test.ts'], hookTimeout: 120_000 } });
