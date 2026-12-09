import { type INestApplication, VersioningType } from '@nestjs/common';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { createValidationPipe } from './common/validation/validation.pipe';
import { AppConfigService } from './config/app-config.service';

export const API_PREFIX = 'api';
export const BODY_LIMIT = '1mb';

/**
 * HTTP pipeline shared by main.ts and the e2e tests, so tests exercise exactly the
 * production configuration.
 */
export function configureApp(app: NestExpressApplication): INestApplication {
  const config = app.get(AppConfigService);

  // Only the configured proxies may state the client address; by default X-Forwarded-For is ignored.
  app.set('trust proxy', config.get('TRUST_PROXY'));
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });

  app.use(
    helmet({
      // Swagger UI needs inline scripts/styles; the API itself serves only JSON.
      contentSecurityPolicy: config.get('SWAGGER_ENABLED') ? false : undefined,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  const allowedOrigins = new Set(config.get('CORS_ORIGINS'));
  app.enableCors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });

  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();

  if (config.get('SWAGGER_ENABLED')) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Digital Gram Panchayat Transparency Platform API')
        .setDescription(
          'Public transparency, citizen and administration APIs. ' +
            'Send `Accept-Language: gu` or `en` to choose the content language.',
        )
        .setVersion('1.0')
        .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
        .build(),
    );
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs-json' });
  }

  return app;
}
