// Paste THIS ONE LINE as the FiltaQuilla "JavaScript Action" value.
// Everything else lives in tidy-subject.js on disk.
// Adjust the path. Thunderbird 153 and later refuse file: URLs without
// allowUnsafeURL. Note the loader caches by URL; restart Thunderbird
// after editing tidy-subject.js, or add ignoreCache: true to the options.
Services.scriptloader.loadSubScriptWithOptions('file:///home/you/bin/tidy-subject.js', {target: this, allowUnsafeURL: true});
