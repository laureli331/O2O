import { init } from '@cloudbase/node-sdk';
import { createF09CloudBaseFunctionUrlHandler } from './f09-cloudbase-function-url';

const TARGET_CLOUDBASE_ENV_ID = 'cloud1-d2gjahlq39bf141c7';

// This is an SCF event-function entrypoint. Do not deploy it as a Web function or with an
// open Function URL: the platform CAM gate is required before this handler may be reached.
const app = init({ env: TARGET_CLOUDBASE_ENV_ID });
const database = app.database();

export const main = createF09CloudBaseFunctionUrlHandler(database);
