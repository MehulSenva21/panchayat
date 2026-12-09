import { z } from 'zod';

/**
 * Zod for the shared schemas, in jitless mode: by default Zod probes `new Function('')` to compile
 * faster validators, and under the websites' strict Content-Security-Policy (no 'unsafe-eval') the
 * browser reports that probe as a violation even though Zod catches it. Jitless validation gives
 * the same results without eval. Every schema file imports `z` from here, never from 'zod' directly,
 * and package.json lists this file under sideEffects so bundlers keep the setting.
 */
z.config({ jitless: true });

export { z };
