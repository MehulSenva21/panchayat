import { ConfigService } from '@nestjs/config';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AppConfigService } from '../../src/config/app-config.service';
import { type Env } from '../../src/config/env.schema';

/** Configuration with some values replaced (already-parsed values, e.g. numbers and booleans). */
class OverriddenConfig extends AppConfigService {
  constructor(
    config: ConfigService<Env, true>,
    private readonly overrides: Partial<Env>,
  ) {
    super(config);
  }

  override get<K extends keyof Env>(key: K): Env[K] {
    return key in this.overrides ? (this.overrides[key] as Env[K]) : super.get(key);
  }
}

/**
 * Boots the full application with the production HTTP pipeline. `config` replaces individual
 * settings for this app only (e.g. turning rate limiting on for the rate-limit tests).
 */
export async function createTestApp(config: Partial<Env> = {}): Promise<NestExpressApplication> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (Object.keys(config).length > 0) {
    builder = builder.overrideProvider(AppConfigService).useFactory({
      factory: (base: ConfigService<Env, true>) => new OverriddenConfig(base, config),
      inject: [ConfigService],
    });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app);
  await app.init();
  return app;
}
