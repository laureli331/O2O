'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readQuickStart(relativePath) {
  const configuredRoot = process.env.O2O_QUICKSTART_PROJECT_PATH;
  if (configuredRoot && !path.isAbsolute(configuredRoot)) {
    throw new Error('O2O_QUICKSTART_PROJECT_PATH must be an absolute path to the existing QuickStart project.');
  }

  const projectRoot = configuredRoot || path.resolve(__dirname, '../../miniprogram');
  const file = path.join(projectRoot, relativePath);
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' || configuredRoot) throw error;
    throw new Error('QuickStart project files are missing. Set O2O_QUICKSTART_PROJECT_PATH to the existing project directory.', {
      cause: error,
    });
  }
}

module.exports = { readQuickStart };
