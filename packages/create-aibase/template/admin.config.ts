import defaults from './admin.defaults.ts';

export default {
  ...defaults,
  plugins: [...(defaults.plugins ?? []), './plugins/hello/index.ts'],
};
