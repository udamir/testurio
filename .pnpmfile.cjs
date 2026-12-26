// tsup writes the declaration files with the compiler API of TypeScript 5, which TypeScript 7 does not have.
// TypeScript is a peer dependency of tsup, and `overrides` and `packageExtensions` cannot give a peer another
// version than the one of the project. Not needed anymore after a move to tsdown.
module.exports = {
	hooks: {
		readPackage(manifest) {
			if (manifest.name === "tsup") {
				delete manifest.peerDependencies.typescript;
				manifest.dependencies.typescript = "5.9.3";
			}
			return manifest;
		},
	},
};
