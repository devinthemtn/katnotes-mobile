// Leave out the dependency list that the Android Gradle plugin encrypts for
// Google Play and embeds in the APK: F-Droid rejects APKs that carry it.
const { withAppBuildGradle } = require('expo/config-plugins');

module.exports = (config) =>
  withAppBuildGradle(config, (c) => {
    if (c.modResults.language !== 'groovy') throw new Error('withFdroid: expected a Groovy app/build.gradle');
    if (c.modResults.contents.includes('dependenciesInfo')) return c;
    const next = c.modResults.contents.replace(
      /^android \{\n/m,
      'android {\n    dependenciesInfo {\n        includeInApk = false\n        includeInBundle = false\n    }\n',
    );
    if (next === c.modResults.contents) throw new Error('withFdroid: no android block in app/build.gradle');
    c.modResults.contents = next;
    return c;
  });
