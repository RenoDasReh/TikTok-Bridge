// Eigene Konfiguration, damit die Bridge auch als eigenständiges Repo lintet.
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**"] },
  ...tseslint.configs.recommended,
);
