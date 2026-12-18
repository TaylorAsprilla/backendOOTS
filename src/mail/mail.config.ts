import { ConfigService } from '@nestjs/config';
import { MailerOptions } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/dist/adapters/handlebars.adapter';
import { join } from 'path';
import { existsSync } from 'fs';

/**
 * Carpeta de plantillas .hbs. En producción solo se despliega `dist/`
 * (no existe `src/`), y Nest copia las plantillas a `dist/mail/templates`,
 * mientras el código compilado vive en `dist/src/mail`. En desarrollo
 * (ts-node/jest) están junto al código fuente.
 */
const resolveTemplatesDir = (): string => {
  const candidates = [
    join(__dirname, 'templates'),
    join(__dirname, '..', '..', 'mail', 'templates'),
    join(process.cwd(), 'dist', 'mail', 'templates'),
    join(process.cwd(), 'src', 'mail', 'templates'),
  ];
  return candidates.find((dir) => existsSync(dir)) ?? candidates[1];
};

/** Logo liviano (240px) incrustado en todos los correos con cid:logo. */
const resolveLogoPath = (): string => {
  const candidates = [
    join(__dirname, '..', '..', 'assets', 'images', 'logo-email.png'),
    join(__dirname, '..', 'assets', 'images', 'logo-email.png'),
    join(process.cwd(), 'dist', 'assets', 'images', 'logo-email.png'),
    join(process.cwd(), 'src', 'assets', 'images', 'logo-email.png'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
};

export const getMailConfig = (configService: ConfigService): MailerOptions => {
  const templatesDir = resolveTemplatesDir();
  return {
    transport: {
      host: configService.get('MAILER_HOST'),
      port: parseInt(configService.get('MAILER_PORT') || '587'),
      secure: false,
      auth: {
        user: configService.get('MAILER_USER'),
        pass: configService.get('MAILER_PASS'),
      },
    },
    defaults: {
      from: `${configService.get('MAILER_FROM_NAME')} <${configService.get('MAILER_FROM')}>`,
      attachments: [
        { filename: 'logo.png', path: resolveLogoPath(), cid: 'logo' },
      ],
    },
    template: {
      dir: templatesDir,
      adapter: new HandlebarsAdapter(undefined, { inlineCssEnabled: false }),
      options: {
        strict: false,
      },
    },
    // El adaptador de Handlebars lee los parciales de esta opción de nivel superior
    options: {
      partials: {
        dir: join(templatesDir, 'partials'),
        options: { strict: false },
      },
    },
  };
};
