const path = require('node:path');
import { defineConfig } from '@tarojs/cli';

export default defineConfig({
  projectName: 'xianglin-mini-program',
  sourceRoot: 'src',
  outputRoot: process.env.TARO_APP_OUTPUT_ROOT ?? 'dist',
  framework: 'react',
  compiler: 'webpack5',
  designWidth: 750,
  deviceRatio: { 640: 1.17, 750: 1, 375: 2, 828: 1.81 },
  cache: { enable: false },
  defineConstants: {
    F04_ENV_ID: JSON.stringify(process.env.TARO_APP_F04_ENV_ID ?? ''),
    F04_FUNCTION_NAME: JSON.stringify(process.env.TARO_APP_F04_FUNCTION_NAME ?? ''),
    F04_COMMUNITIES: JSON.stringify(process.env.TARO_APP_F04_COMMUNITIES ?? '[]'),
    IDENTITY_WITHDRAWAL_ENV: JSON.stringify(process.env.TARO_APP_IDENTITY_WITHDRAWAL_ENV ?? ''),
    IDENTITY_WITHDRAWAL_FUNCTION: JSON.stringify(process.env.TARO_APP_IDENTITY_WITHDRAWAL_FUNCTION ?? ''),
  },
  mini: {
    compile: { include: [path.resolve(__dirname, '../../../packages/shared/src'), path.resolve(__dirname, '../../../packages/wechat-adapter/src')] },
    postcss: {
      pxtransform: { enable: true },
      cssModules: { enable: false },
    },
  },
});
