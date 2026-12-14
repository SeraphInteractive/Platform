import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

export default tseslint.config(
    { ignores: [".next/**", "node_modules/**", "next-env.d.ts", "src/Components/Ui/**", "*.config.*", "eslint.config.mjs"] },
    ...nextVitals,
    ...nextTypeScript,
    ...tseslint.configs.strictTypeChecked,
    ...tseslint.configs.stylisticTypeChecked,
    {
        settings: { react: { version: "19.3" } },
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname
            }
        },
        rules: {
            "@typescript-eslint/explicit-function-return-type": "off",
            "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
            "@typescript-eslint/no-floating-promises": "error",
            "@typescript-eslint/require-await": "off",
            "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
            "@typescript-eslint/no-non-null-assertion": "off",
            "@typescript-eslint/non-nullable-type-assertion-style": "off",
            "@typescript-eslint/no-unsafe-enum-assignment": "off",
            "@typescript-eslint/no-deprecated": "off",
            "@typescript-eslint/no-unnecessary-condition": "off",
            "@typescript-eslint/use-unknown-in-catch-callback-variable": "off",
            "@typescript-eslint/prefer-optional-chain": "off",
            "@typescript-eslint/no-confusing-void-expression": "off",
            "@typescript-eslint/no-unused-vars": "off",
            "@typescript-eslint/no-unnecessary-type-assertion": "off",
            "@typescript-eslint/prefer-regexp-exec": "off",
            "@typescript-eslint/no-misused-promises": "off",
            "@typescript-eslint/prefer-nullish-coalescing": "off",
            "@typescript-eslint/no-inferrable-types": "off",
            "react-hooks/set-state-in-effect": "off",
            "react-hooks/exhaustive-deps": "off",
            "@next/next/no-img-element": "off",
            eqeqeq: ["error", "always"],
            "no-console": "error",
            curly: "off"
        }
    },
    // WCAG 2.2: eslint-plugin-jsx-a11y is registered by eslint-config-next, which only enables a few of its rules.
    // These are its recommended rules, written out so the plugin need not become a direct dependency.
    {
        files: ["src/**/*.tsx"],
        settings: {
            "jsx-a11y": {
                components: { Button: "button", Input: "input", Textarea: "textarea", Label: "label", Link: "a", Image: "img" }
            }
        },
        rules: {
            "jsx-a11y/alt-text": "error",
            "jsx-a11y/anchor-has-content": "error",
            "jsx-a11y/anchor-is-valid": "error",
            "jsx-a11y/aria-activedescendant-has-tabindex": "error",
            "jsx-a11y/aria-props": "error",
            "jsx-a11y/aria-proptypes": "error",
            "jsx-a11y/aria-role": "error",
            "jsx-a11y/aria-unsupported-elements": "error",
            "jsx-a11y/autocomplete-valid": "error",
            "jsx-a11y/click-events-have-key-events": "error",
            "jsx-a11y/heading-has-content": "error",
            "jsx-a11y/html-has-lang": "error",
            "jsx-a11y/iframe-has-title": "error",
            "jsx-a11y/img-redundant-alt": "error",
            "jsx-a11y/interactive-supports-focus": [
                "error",
                { tabbable: ["button", "checkbox", "link", "searchbox", "spinbutton", "switch", "textbox"] }
            ],
            "jsx-a11y/label-has-associated-control": [
                "error",
                {
                    assert: "either",
                    controlComponents: ["Input", "Textarea", "Checkbox", "RadioGroupItem", "Switch", "SelectTrigger"],
                    depth: 3
                }
            ],
            "jsx-a11y/media-has-caption": "error",
            "jsx-a11y/mouse-events-have-key-events": "error",
            "jsx-a11y/no-access-key": "error",
            "jsx-a11y/no-autofocus": ["error", { ignoreNonDOM: true }],
            "jsx-a11y/no-distracting-elements": "error",
            "jsx-a11y/no-interactive-element-to-noninteractive-role": ["error", { tr: ["none", "presentation"], canvas: ["img"] }],
            "jsx-a11y/no-noninteractive-element-interactions": [
                "error",
                {
                    handlers: ["onClick", "onError", "onLoad", "onMouseDown", "onMouseUp", "onKeyPress", "onKeyDown", "onKeyUp"],
                    alert: ["onKeyUp", "onKeyDown", "onKeyPress"],
                    body: ["onError", "onLoad"],
                    dialog: ["onKeyUp", "onKeyDown", "onKeyPress"],
                    iframe: ["onError", "onLoad"],
                    img: ["onError", "onLoad"]
                }
            ],
            "jsx-a11y/no-noninteractive-element-to-interactive-role": [
                "error",
                {
                    ul: ["listbox", "menu", "menubar", "radiogroup", "tablist", "tree", "treegrid"],
                    ol: ["listbox", "menu", "menubar", "radiogroup", "tablist", "tree", "treegrid"],
                    li: ["menuitem", "menuitemradio", "menuitemcheckbox", "option", "row", "tab", "treeitem"],
                    table: ["grid"],
                    td: ["gridcell"],
                    fieldset: ["radiogroup", "presentation"]
                }
            ],
            // scrollable regions must be focusable so keyboard users can scroll them
            "jsx-a11y/no-noninteractive-tabindex": ["error", { tags: [], roles: ["tabpanel", "region"], allowExpressionValues: true }],
            "jsx-a11y/no-redundant-roles": "error",
            "jsx-a11y/no-static-element-interactions": [
                "error",
                { allowExpressionValues: true, handlers: ["onClick", "onMouseDown", "onMouseUp", "onKeyPress", "onKeyDown", "onKeyUp"] }
            ],
            "jsx-a11y/role-has-required-aria-props": "error",
            "jsx-a11y/role-supports-aria-props": "error",
            "jsx-a11y/scope": "error",
            "jsx-a11y/tabindex-no-positive": "error"
        }
    }
);
