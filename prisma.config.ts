import 'dotenv/config';
import { defineConfig } from 'prisma/config';
import { databaseUrl } from './src/lib/databaseUrl';

export default defineConfig({
    schema: 'src/prisma/schema.prisma',
    datasource: {
        url: databaseUrl({ pooled: false }) ?? '',
    },
});
