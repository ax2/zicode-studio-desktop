//! Built-in plugin manifests with their core and default-enable flags.

use serde_json::{json, Value};

pub(super) fn builtin_manifests() -> Vec<(Value, bool, bool)> {
    vec![
        (crate::browser::manifest(), true, false),
        (crate::visual_assets::manifest(), true, true),
        (
            json!({
                "schemaVersion": 1,
                "id": "core.chat",
                "name": "Chat",
                "description": "Pi conversations, sessions, tools, and workspace context.",
                "version": "1.0.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "contributes": {
                    "activities": [{ "id": "chat", "title": "Chat", "order": 0 }],
                    "views": [
                        { "id": "chat.sessions", "activity": "chat", "location": "sidebar", "title": "Sessions" },
                        { "id": "chat.main", "activity": "chat", "location": "main", "title": "Chat" }
                    ]
                }
            }),
            true,
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.projects",
                "name": "Projects",
                "description": "Persistent workspaces that connect conversations, notes, files, and artifacts.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:projects.overview"],
                "contributes": {
                    "activities": [{ "id": "projects", "title": "Projects", "order": 50 }],
                    "views": [
                        { "id": "projects.navigation", "activity": "projects", "location": "sidebar", "title": "Project" },
                        { "id": "projects.overview", "activity": "projects", "location": "main", "title": "Project workspace" }
                    ],
                    "commands": [{ "id": "projects.open", "title": "Open project overview" }]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store project instructions and preferences" }]
                }
            }),
            false,
            // P2-6: project workspace is enabled so the shared project context
            // (instructions, budget, knowledge connections) applies across apps.
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.tasks",
                "name": "Tasks",
                "description": "One place to monitor, recover, pause, and review background work.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:tasks.center"],
                "contributes": {
                    "activities": [{ "id": "tasks", "title": "Tasks", "order": 75 }],
                    "views": [
                        { "id": "tasks.filters", "activity": "tasks", "location": "sidebar", "title": "Task filters" },
                        { "id": "tasks.center", "activity": "tasks", "location": "main", "title": "Task center" }
                    ],
                    "commands": [{ "id": "tasks.open", "title": "Open task center" }]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store task status and history" }],
                    "optional": [{ "name": "notifications.send", "reason": "Notify when background work needs attention" }]
                }
            }),
            false,
            // Task center: dispatch, recovery, completion, and notifications are
            // complete and verified end-to-end (2026-08-20).
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.notes",
                "name": "Notes",
                "description": "Local-first Markdown notebooks and web capture.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": [
                    "onView:notes.library",
                    "onCommand:notes.captureUrl",
                    "onCapability:notes.search",
                    "onCapability:notes.get",
                    "onCapability:notes.create",
                    "onCapability:notes.extractWeb"
                ],
                "contributes": {
                    "activities": [{ "id": "notes", "title": "Notes", "order": 100 }],
                    "views": [
                        { "id": "notes.library", "activity": "notes", "location": "sidebar", "title": "Notebooks" },
                        { "id": "notes.editor", "activity": "notes", "location": "main", "title": "Notes" }
                    ],
                    "commands": [
                        { "id": "notes.new", "title": "New note" },
                        { "id": "notes.captureUrl", "title": "Capture URL" }
                    ],
                    "capabilities": [
                        {
                            "id": "notes.search",
                            "title": "Search notes",
                            "directory": { "categoryId": "knowledge", "aliases": ["搜索笔记", "笔记查找"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "query": { "type": "string", "minLength": 1, "maxLength": 500 },
                                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                                },
                                "required": ["query"]
                            }
                        },
                        {
                            "id": "notes.get",
                            "title": "Read note",
                            "directory": { "categoryId": "knowledge", "aliases": ["读取笔记", "查看笔记"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "notebookId": { "type": "string", "minLength": 1, "maxLength": 100 },
                                    "noteId": { "type": "string", "minLength": 1, "maxLength": 100 }
                                },
                                "required": ["notebookId", "noteId"]
                            }
                        },
                        {
                            "id": "notes.create",
                            "title": "Create note",
                            "directory": { "categoryId": "knowledge", "aliases": ["新建笔记", "创建笔记"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "notebookId": { "type": "string", "minLength": 1, "maxLength": 100 },
                                    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                                    "content": { "type": "string", "maxLength": 1000000 },
                                    "tags": {
                                        "type": "array",
                                        "maxItems": 20,
                                        "items": { "type": "string", "minLength": 1, "maxLength": 64 }
                                    }
                                },
                                "required": ["notebookId", "title"]
                            }
                        },
                        {
                            "id": "notes.extractWeb",
                            "title": "Extract web article",
                            "directory": { "categoryId": "knowledge", "aliases": ["提取网页正文", "网页文章提取"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "url": { "type": "string", "minLength": 1, "maxLength": 2000 }
                                },
                                "required": ["url"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "notes_search",
                            "title": "Search notes",
                            "description": "Search local Markdown notes managed by ZiCode Notes.",
                            "capability": "notes.search",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "query": { "type": "string", "minLength": 1, "maxLength": 500 },
                                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                                },
                                "required": ["query"]
                            }
                        },
                        {
                            "name": "notes_get",
                            "title": "Read note",
                            "description": "Read a specific local Markdown note after finding it.",
                            "capability": "notes.get",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "notebookId": { "type": "string" },
                                    "noteId": { "type": "string" }
                                },
                                "required": ["notebookId", "noteId"]
                            }
                        },
                        {
                            "name": "notes_create",
                            "title": "Create note",
                            "description": "Create a new local Markdown note in a user-selected notebook.",
                            "capability": "notes.create",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "notebookId": { "type": "string" },
                                    "title": { "type": "string" },
                                    "content": { "type": "string" },
                                    "tags": { "type": "array", "items": { "type": "string" } }
                                },
                                "required": ["notebookId", "title"]
                            }
                        },
                        {
                            "name": "notes_extract_web",
                            "title": "Extract web article",
                            "description": "Fetch a public web page and extract its main article content (removing navigation, header, footer, ads and sidebars) as readable Markdown that preserves headings, lists, links, images, quotes, code and tables.",
                            "capability": "notes.extractWeb",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "url": { "type": "string", "minLength": 1, "maxLength": 2000 }
                                },
                                "required": ["url"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store local notebooks and indexes" }],
                    "optional": [
                        { "name": "network.fetch", "reason": "Capture a user-selected web page" },
                        { "name": "pi.tools.register", "reason": "Expose approved note tools to Pi" }
                    ]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.ocr",
                "name": "OCR",
                "description": "Extract text from screenshots and images using the system OCR engine.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": {
                    "tool.directory.v1": "=1.0.0-preview.1",
                    "resource.host.input.v1": "=1.0.0-preview.1",
                    "resource.input.types.v1": "=1.0.0-preview.1",
                    "output.schema.v1": "=1.0.0-rc.1"
                },
                "activationEvents": ["onView:ocr.workbench", "onCapability:ocr.text"],
                "contributes": {
                    "activities": [{ "id": "ocr", "title": "OCR", "order": 110 }],
                    "views": [
                        { "id": "ocr.sidebar", "activity": "ocr", "location": "sidebar", "title": "OCR" },
                        { "id": "ocr.workbench", "activity": "ocr", "location": "main", "title": "Text Extraction" }
                    ],
                    "commands": [{ "id": "ocr.open", "title": "Open Text Extraction" }],
                    "capabilities": [
                        {
                            "id": "ocr.text",
                            "title": "Extract text from image",
                            "directory": { "categoryId": "text", "aliases": ["图片文字识别", "提取图片文字"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string", "minLength": 1, "maxLength": 20000000 },
                                    "language": { "type": "string", "minLength": 1, "maxLength": 40 }
                                },
                                "required": ["image"]
                            }
                        },
                        {
                            "id": "ocr.resource-text",
                            "title": "Extract text from shared image",
                            "description": "Run local Windows OCR on an image output you explicitly shared.",
                            "resourceInputProfile": "resource.host.ocr-input.v1",
                            "resourceInputMimeTypes": ["image/png", "image/jpeg", "image/webp"],
                            "directory": { "categoryId": "text", "aliases": ["识别图片输出", "图片转文字"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "language": { "type": "string", "enum": ["en-US", "zh-CN", "ja-JP"] }
                                }
                            },
                            "outputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "ok": { "type": "boolean" },
                                    "text": { "type": "string" },
                                    "charCount": { "type": "integer", "minimum": 0 }
                                },
                                "required": ["ok", "text", "charCount"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "ocr_text",
                            "title": "Extract text from image",
                            "description": "Recognize text in a screenshot or image (a data URL or local file path).",
                            "capability": "ocr.text",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string" }
                                },
                                "required": ["image"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [
                        { "name": "storage.plugin", "reason": "Read the selected image for OCR" },
                        { "name": "resource.read", "reason": "Read an image output only after you explicitly share it" }
                    ],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose OCR to Pi" }]
                }
            }),
            false,
            false,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.watch",
                "name": "Web Watch",
                "description": "Detect when public web pages change with content hash checks.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": ["onView:watch.center", "onCapability:watch.check"],
                "contributes": {
                    "activities": [{ "id": "watch", "title": "Web Watch", "order": 109 }],
                    "views": [
                        { "id": "watch.sidebar", "activity": "watch", "location": "sidebar", "title": "Web Watch" },
                        { "id": "watch.center", "activity": "watch", "location": "main", "title": "Web Watch" }
                    ],
                    "commands": [{ "id": "watch.open", "title": "Open Web Watch" }],
                    "capabilities": [
                        {
                            "id": "watch.add",
                            "title": "Add page watcher",
                            "directory": { "categoryId": "web", "aliases": ["添加网页监控", "监控网页"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
                                    "url": { "type": "string", "minLength": 1, "maxLength": 2000 }
                                },
                                "required": ["name", "url"]
                            }
                        },
                        {
                            "id": "watch.check",
                            "title": "Check page watcher",
                            "directory": { "categoryId": "web", "aliases": ["检查网页监控", "检查网页变化"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "id": { "type": "string", "minLength": 1, "maxLength": 100 }
                                },
                                "required": ["id"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "watch_add",
                            "title": "Add page watcher",
                            "description": "Add a public web page to the watch list.",
                            "capability": "watch.add",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "name": { "type": "string" },
                                    "url": { "type": "string" }
                                },
                                "required": ["name", "url"]
                            }
                        },
                        {
                            "name": "watch_check",
                            "title": "Check page watcher",
                            "description": "Fetch a watched page and report whether its content changed.",
                            "capability": "watch.check",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "id": { "type": "string" }
                                },
                                "required": ["id"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store local watch subscriptions and check history" }],
                    "optional": [
                        { "name": "network.fetch", "reason": "Fetch watched public pages" },
                        { "name": "pi.tools.register", "reason": "Expose web watch to Pi" }
                    ]
                }
            }),
            false,
            false,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.translate",
                "name": "Translate",
                "description": "Translate text between languages using the configured model.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": ["onView:translate.workbench", "onCapability:translate.text"],
                "contributes": {
                    "activities": [{ "id": "translate", "title": "Translate", "order": 107 }],
                    "views": [
                        { "id": "translate.sidebar", "activity": "translate", "location": "sidebar", "title": "Translate" },
                        { "id": "translate.workbench", "activity": "translate", "location": "main", "title": "Translation" }
                    ],
                    "commands": [{ "id": "translate.open", "title": "Open Translation" }],
                    "capabilities": [
                        {
                            "id": "translate.text",
                            "title": "Translate text",
                            "directory": { "categoryId": "text", "aliases": ["翻译", "翻译文本"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "text": { "type": "string", "minLength": 1, "maxLength": 50000 },
                                    "targetLang": { "type": "string", "minLength": 1, "maxLength": 40 },
                                    "sourceLang": { "type": "string", "maxLength": 40 },
                                    "provider": { "type": "string", "minLength": 1, "maxLength": 120 },
                                    "model": { "type": "string", "maxLength": 120 }
                                },
                                "required": ["text", "targetLang", "provider", "model"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "translate_text",
                            "title": "Translate text",
                            "description": "Translate text using an explicitly selected OpenAI-compatible provider and model configured in this scene. No default service is selected.",
                            "capability": "translate.text",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "text": { "type": "string" },
                                    "targetLang": { "type": "string" },
                                    "sourceLang": { "type": "string" },
                                    "provider": { "type": "string" },
                                    "model": { "type": "string" }
                                },
                                "required": ["text", "targetLang", "provider", "model"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "network.fetch", "reason": "Call the model gateway for translation" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose translation to Pi" }]
                }
            }),
            false,
            true,
        ),
        (json!({
            "schemaVersion":1, "id":"com.zicode.blog", "name":"Blog",
            "description":"Write and organize static blog articles","version":"0.1.0","publisher":"zicode",
            "engines":{"pluginApi":"^1.0.0"},"activationEvents":["onView:blog.dashboard"],
            "contributes":{"activities":[{"id":"blog","title":"Blog","order":127}],
              "views":[{"id":"blog.dashboard","activity":"blog","location":"main","title":"Blog"}],
              "commands":[{"id":"blog.open","title":"Open Blog"}]},
            "permissions":{"required":[],"optional":[]}
        }), true, true),
        (json!({
            "schemaVersion":1, "id":"com.zicode.mail", "name":"Mail",
            "description":"Mail for Gmail and Alibaba Mail","version":"0.1.0","publisher":"zicode",
            "engines":{"pluginApi":"^1.0.0"},"activationEvents":["onView:mail.dashboard"],
            "contributes":{"activities":[{"id":"mail","title":"Mail","order":126}],
              "views":[{"id":"mail.dashboard","activity":"mail","location":"main","title":"Mail"}],
              "commands":[{"id":"mail.open","title":"Open Mail"}]},
            "permissions":{"required":[{"name":"storage.plugin","reason":"Keep mailbox accounts and drafts on this device"}]}
        }), true, true),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.habits",
                "name": "Habits",
                "description": "Track daily habits and metrics with streaks and history.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": [
                    "onView:habits.dashboard",
                    "onCapability:habits.list",
                    "onCapability:habits.toggle"
                ],
                "contributes": {
                    "activities": [{ "id": "habits", "title": "Habits", "order": 108 }],
                    "views": [
                        { "id": "habits.sidebar", "activity": "habits", "location": "sidebar", "title": "Habits" },
                        { "id": "habits.dashboard", "activity": "habits", "location": "main", "title": "Habit Tracker" }
                    ],
                    "commands": [{ "id": "habits.open", "title": "Open Habit Tracker" }],
                    "capabilities": [
                        {
                            "id": "habits.list",
                            "title": "List habits",
                            "directory": { "categoryId": "other", "aliases": ["查看习惯", "习惯列表"] },
                            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} }
                        },
                        {
                            "id": "habits.toggle",
                            "title": "Toggle habit",
                            "directory": { "categoryId": "other", "aliases": ["切换习惯状态", "习惯打卡"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "habitId": { "type": "string", "minLength": 1, "maxLength": 100 },
                                    "date": { "type": "string", "minLength": 10, "maxLength": 10 }
                                },
                                "required": ["habitId", "date"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "habits_list",
                            "title": "List habits",
                            "description": "List the user's habits and their recent check-in history.",
                            "capability": "habits.list",
                            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} }
                        },
                        {
                            "name": "habits_toggle",
                            "title": "Toggle habit",
                            "description": "Mark a habit as done (or undone) for a given YYYY-MM-DD date.",
                            "capability": "habits.toggle",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "habitId": { "type": "string" },
                                    "date": { "type": "string" }
                                },
                                "required": ["habitId", "date"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store habits and check-ins" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose habits to Pi" }]
                }
            }),
            false,
            false,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.graph",
                "name": "Knowledge Graph",
                "description": "Visualize note links, backlinks, similar notes and conflicts.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:graph.main"],
                "contributes": {
                    "activities": [{ "id": "graph", "title": "Knowledge Graph", "order": 106 }],
                    "views": [
                        { "id": "graph.sidebar", "activity": "graph", "location": "sidebar", "title": "Graph" },
                        { "id": "graph.main", "activity": "graph", "location": "main", "title": "Knowledge Graph" }
                    ],
                    "commands": [{ "id": "graph.open", "title": "Open Knowledge Graph" }]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Read note links and similarity data" }]
                }
            }),
            false,
            false,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.idphoto",
                "name": "ID Photo",
                "description": "ID photo layout: crop to templates, replace backgrounds, and arrange printable sheets.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": ["onView:idphoto.workbench", "onCapability:idphoto.layout"],
                "contributes": {
                    "activities": [{ "id": "idphoto", "title": "ID Photo", "order": 200 }],
                    "views": [
                        { "id": "idphoto.sidebar", "activity": "idphoto", "location": "sidebar", "title": "ID Photo" },
                        { "id": "idphoto.workbench", "activity": "idphoto", "location": "main", "title": "ID Photo Layout" }
                    ],
                    "commands": [{ "id": "idphoto.open", "title": "Open ID Photo Layout" }],
                    "capabilities": [
                        {
                            "id": "idphoto.layout",
                            "title": "证件照排版",
                            "directory": { "categoryId": "media", "aliases": ["排版证件照", "ID photo layout"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string", "minLength": 1, "maxLength": 20000000 },
                                    "template": { "type": "string", "enum": ["one_inch", "small_one_inch", "large_one_inch", "two_inch", "small_two_inch", "visa", "passport", "driving", "us_visa"] },
                                    "sheet": { "type": "string", "enum": ["5inch", "6inch", "a4"] },
                                    "background": { "type": "string", "enum": ["keep", "white", "red", "blue", "lightblue"] },
                                    "tolerance": { "type": "integer", "minimum": 0, "maximum": 255 },
                                    "cols": { "type": "integer", "minimum": 1, "maximum": 30 },
                                    "rows": { "type": "integer", "minimum": 1, "maximum": 30 },
                                    "borderPx": { "type": "integer", "minimum": 0, "maximum": 20 }
                                },
                                "required": ["image", "template", "sheet"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "idphoto_layout",
                            "title": "证件照排版",
                            "description": "把一张人像照片按证件照模板（一寸/二寸/签证等）裁剪、可选替换底色（白/红/蓝/浅蓝），排版到打印纸（5寸/6寸/A4）并输出 PNG；返回可直接展示与打印的图片地址。image 传 PNG、JPEG 或 WebP 的 Base64 data URL，或当前工作区内不超过 64 MiB 的普通图片文件相对路径或绝对路径。工作区之外的原图请在证件照工作台选择。",
                            "capability": "idphoto.layout",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string", "minLength": 1, "maxLength": 20000000 },
                                    "template": { "type": "string", "enum": ["one_inch", "small_one_inch", "large_one_inch", "two_inch", "small_two_inch", "visa", "passport", "driving", "us_visa"] },
                                    "sheet": { "type": "string", "enum": ["5inch", "6inch", "a4"] },
                                    "background": { "type": "string", "enum": ["keep", "white", "red", "blue", "lightblue"] },
                                    "tolerance": { "type": "integer", "minimum": 0, "maximum": 255 },
                                    "cols": { "type": "integer", "minimum": 1, "maximum": 30 },
                                    "rows": { "type": "integer", "minimum": 1, "maximum": 30 },
                                    "borderPx": { "type": "integer", "minimum": 0, "maximum": 20 }
                                },
                                "required": ["image", "template", "sheet"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "保存证件照排版输出" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "向 Pi 提供证件照排版工具" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.imagetools",
                "name": "Image Tools",
                "description": "Image toolbox: resize, format/quality conversion, flip, rotate and grid concat.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": ["onView:imagetools.workbench", "onCapability:imagetools.process", "onCapability:imagetools.concat"],
                "contributes": {
                    "activities": [{ "id": "imagetools", "title": "Image Tools", "order": 250 }],
                    "views": [
                        { "id": "imagetools.sidebar", "activity": "imagetools", "location": "sidebar", "title": "Image Tools" },
                        { "id": "imagetools.workbench", "activity": "imagetools", "location": "main", "title": "Image Tools" }
                    ],
                    "commands": [{ "id": "imagetools.open", "title": "Open Image Tools" }],
                    "capabilities": [
                        {
                            "id": "imagetools.process",
                            "title": "Process image",
                            "directory": { "categoryId": "media", "aliases": ["处理图片", "图片处理"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string", "minLength": 1, "maxLength": 20000000 },
                                    "resize": {
                                        "type": "object",
                                        "properties": {
                                            "width": { "type": "integer", "minimum": 1, "maximum": 20000 },
                                            "height": { "type": "integer", "minimum": 1, "maximum": 20000 },
                                            "fit": { "type": "string", "enum": ["contain", "cover", "stretch"] }
                                        }
                                    },
                                    "format": { "type": "string", "enum": ["png", "jpeg", "webp"] },
                                    "quality": { "type": "integer", "minimum": 1, "maximum": 100 },
                                    "rotate": { "type": "integer", "enum": [90, 180, 270] },
                                    "flip": { "type": "string", "enum": ["horizontal", "vertical", "both"] }
                                },
                                "required": ["image"]
                            }
                        },
                        {
                            "id": "imagetools.concat",
                            "title": "Concat images",
                            "directory": { "categoryId": "media", "aliases": ["拼接图片", "图片拼接"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "images": { "type": "array", "minItems": 1, "maxItems": 50, "items": { "type": "string", "minLength": 1, "maxLength": 20000000 } },
                                    "columns": { "type": "integer", "minimum": 1, "maximum": 20 },
                                    "gap": { "type": "integer", "minimum": 0, "maximum": 200 },
                                    "background": { "type": "string", "minLength": 1, "maxLength": 16 }
                                },
                                "required": ["images"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "image_process",
                            "title": "Process image",
                            "description": "Resize, convert format/quality, rotate or flip an image (input as a data URL or local file path).",
                            "capability": "imagetools.process",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "image": { "type": "string" },
                                    "resize": { "type": "object" },
                                    "format": { "type": "string", "enum": ["png", "jpeg", "webp"] },
                                    "quality": { "type": "integer", "minimum": 1, "maximum": 100 },
                                    "rotate": { "type": "integer", "enum": [90, 180, 270] },
                                    "flip": { "type": "string", "enum": ["horizontal", "vertical", "both"] }
                                },
                                "required": ["image"]
                            }
                        },
                        {
                            "name": "image_concat",
                            "title": "Concat images",
                            "description": "Arrange multiple images into a grid (data URLs or local file paths) and output one combined PNG.",
                            "capability": "imagetools.concat",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "images": { "type": "array", "items": { "type": "string" } },
                                    "columns": { "type": "integer", "minimum": 1, "maximum": 20 },
                                    "gap": { "type": "integer", "minimum": 0, "maximum": 200 },
                                    "background": { "type": "string" }
                                },
                                "required": ["images"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Save processed image output" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose image tools to Pi" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.clipboard",
                "name": "Clipboard",
                "description": "A quick capture inbox for text and URLs before you organize them.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": [
                    "onView:clipboard.inbox",
                    "onCapability:clipboard.add",
                    "onCapability:clipboard.list"
                ],
                "contributes": {
                    "activities": [{ "id": "clipboard", "title": "Clipboard", "order": 255 }],
                    "views": [
                        { "id": "clipboard.sidebar", "activity": "clipboard", "location": "sidebar", "title": "Clipboard" },
                        { "id": "clipboard.inbox", "activity": "clipboard", "location": "main", "title": "Clipboard Inbox" }
                    ],
                    "commands": [{ "id": "clipboard.open", "title": "Open Clipboard Inbox" }],
                    "capabilities": [
                        {
                            "id": "clipboard.add",
                            "title": "Add to clipboard inbox",
                            "directory": { "categoryId": "text", "aliases": ["加入剪贴板收件箱", "收藏剪贴板文本"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "text": { "type": "string", "minLength": 1, "maxLength": 200000 },
                                    "source": { "type": "string", "maxLength": 64 }
                                },
                                "required": ["text"]
                            }
                        },
                        {
                            "id": "clipboard.list",
                            "title": "List clipboard inbox",
                            "directory": { "categoryId": "text", "aliases": ["查看剪贴板收件箱", "剪贴板收件箱列表"] },
                            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "clipboard_add",
                            "title": "Add to clipboard inbox",
                            "description": "Capture a piece of text or a URL into the workspace clipboard inbox for later organization.",
                            "capability": "clipboard.add",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "text": { "type": "string" },
                                    "source": { "type": "string" }
                                },
                                "required": ["text"]
                            }
                        },
                        {
                            "name": "clipboard_list",
                            "title": "List clipboard inbox",
                            "description": "List the current clipboard inbox items in this workspace.",
                            "capability": "clipboard.list",
                            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store captured clipboard items" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose the clipboard inbox to Pi" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.resource-inspector",
                "name": "Resource Inspector",
                "description": "Inspect a user-confirmed image resource in memory and report its basic metadata.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": {
                    "tool.directory.v1": "=1.0.0-preview.1",
                    "resource.host.input.v1": "=1.0.0-preview.1",
                    "resource.input.types.v1": "=1.0.0-preview.1"
                },
                "runtime": { "resourceInputProfile": "resource.host.image-input.v1" },
                "activationEvents": ["onCapability:image.inspect"],
                "contributes": {
                    "capabilities": [
                        {
                            "id": "image.inspect",
                            "title": "Inspect image resource",
                            "resourceInputMimeTypes": ["image/png", "image/jpeg", "image/webp"],
                            "directory": { "categoryId": "media", "aliases": ["查看图片信息", "图片元数据"] },
                            "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "resource.read", "reason": "Read the image resource you explicitly shared" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.text-inspector",
                "name": "Text Inspector",
                "description": "Inspect a user-confirmed UTF-8 text resource in memory.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": {
                    "tool.directory.v1": "=1.0.0-preview.1",
                    "resource.host.input.v1": "=1.0.0-preview.1",
                    "resource.input.types.v1": "=1.0.0-preview.1",
                    "output.schema.v1": "=1.0.0-rc.1"
                },
                "runtime": { "resourceInputProfile": "resource.host.text-input.v1" },
                "activationEvents": ["onCapability:text.inspect"],
                "contributes": {
                    "capabilities": [{
                        "id": "text.inspect",
                        "title": "Inspect text resource",
                        "description": "Show a bounded preview and counts for explicitly shared UTF-8 text.",
                        "resourceInputMimeTypes": ["text/plain", "application/json"],
                        "directory": { "categoryId": "text", "aliases": ["查看文本", "文本预览"] },
                        "inputSchema": { "type": "object", "additionalProperties": false, "properties": {} },
                        "outputSchema": {
                            "type": "object", "additionalProperties": false,
                            "properties": {
                                "ok": { "type": "boolean" },
                                "mimeType": { "type": "string", "enum": ["text/plain", "application/json"] },
                                "byteLength": { "type": "integer", "minimum": 0 },
                                "charCount": { "type": "integer", "minimum": 0 },
                                "text": { "type": "string" },
                                "truncated": { "type": "boolean" }
                            },
                            "required": ["ok", "mimeType", "byteLength", "charCount", "text", "truncated"]
                        },
                        "maxResultBytes": 32768
                    }]
                },
                "permissions": {
                    "required": [{ "name": "resource.read", "reason": "Read the text resource you explicitly shared" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 2,
                "id": "com.zicode.documents",
                "name": "Documents",
                "description": "Import PDF and DOCX files as readable Markdown.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "zicode": ">=0.4.2 <1.0.0", "pluginApi": "^1.0.0" },
                "requiredProfiles": { "tool.directory.v1": "=1.0.0-preview.1" },
                "activationEvents": ["onView:documents.workbench", "onCapability:documents.import"],
                "contributes": {
                    "activities": [{ "id": "documents", "title": "Documents", "order": 260 }],
                    "views": [
                        { "id": "documents.sidebar", "activity": "documents", "location": "sidebar", "title": "Documents" },
                        { "id": "documents.workbench", "activity": "documents", "location": "main", "title": "Document Import" }
                    ],
                    "commands": [{ "id": "documents.open", "title": "Open Document Import" }],
                    "capabilities": [
                        {
                            "id": "documents.import",
                            "title": "Import document",
                            "directory": { "categoryId": "files", "aliases": ["导入文档", "文档导入"] },
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "document": { "type": "string", "minLength": 1, "maxLength": 50000000 },
                                    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                                    "kind": { "type": "string", "enum": ["pdf", "docx"] }
                                },
                                "required": ["document"]
                            }
                        }
                    ],
                    "piTools": [
                        {
                            "name": "documents_import",
                            "title": "Import document",
                            "description": "Convert a PDF or DOCX document (a data URL or local file path) into readable Markdown, preserving headings, paragraphs, and lists.",
                            "capability": "documents.import",
                            "inputSchema": {
                                "type": "object",
                                "additionalProperties": false,
                                "properties": {
                                    "document": { "type": "string" },
                                    "title": { "type": "string" },
                                    "kind": { "type": "string", "enum": ["pdf", "docx"] }
                                },
                                "required": ["document"]
                            }
                        }
                    ]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Read documents selected by the user" }],
                    "optional": [{ "name": "pi.tools.register", "reason": "Expose document import to Pi" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.automation",
                "name": "Automation",
                "description": "Scheduled, approval-aware workflows with retries and auditable history.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:automation.center"],
                "contributes": {
                    "activities": [{ "id": "automation", "title": "Automation", "order": 150 }],
                    "views": [
                        { "id": "automation.navigation", "activity": "automation", "location": "sidebar", "title": "Automations" },
                        { "id": "automation.center", "activity": "automation", "location": "main", "title": "Automation center" }
                    ],
                    "commands": [{ "id": "automation.open", "title": "Open automations" }]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store workflow definitions and run history" }],
                    "optional": [{ "name": "notifications.send", "reason": "Notify when a workflow needs approval" }]
                }
            }),
            false,
            // Scheduler: enqueue, approval, system notifications, and run-again
            // are complete and verified end-to-end (2026-08-20).
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.finance",
                "name": "Finance",
                "description": "Research, screening, deterministic backtests, and paper accounts.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:finance.workbench"],
                "contributes": {
                    "activities": [{ "id": "finance", "title": "Finance", "order": 200 }],
                    "views": [
                        { "id": "finance.research", "activity": "finance", "location": "sidebar", "title": "Research" },
                        { "id": "finance.workbench", "activity": "finance", "location": "main", "title": "Finance Workbench" }
                    ],
                    "commands": [
                        { "id": "finance.openWorkbench", "title": "Open workbench" },
                        { "id": "finance.configuration", "title": "Configuration" }
                    ]
                },
                "permissions": {
                    "optional": [
                        { "name": "network.fetch", "reason": "Request approved market data providers" },
                        { "name": "pi.runtime.read", "reason": "Read active Pi session context" }
                    ]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.artifacts",
                "name": "Artifacts",
                "description": "Reports, charts, files, provenance, and exports from every plugin.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:artifacts.library"],
                "contributes": {
                    "activities": [{ "id": "artifacts", "title": "Artifacts", "order": 300 }],
                    "views": [
                        { "id": "artifacts.library", "activity": "artifacts", "location": "main", "title": "Artifacts" }
                    ],
                    "commands": [{ "id": "artifacts.export", "title": "Export" }]
                },
                "permissions": {
                    "required": [{ "name": "storage.plugin", "reason": "Store artifact metadata and resource handles" }]
                }
            }),
            false,
            true,
        ),
        (
            json!({
                "schemaVersion": 1,
                "id": "com.zicode.articles",
                "name": "Articles",
                "description": "Create and publish articles to the Astro blog and WeChat Official Account.",
                "version": "0.1.0",
                "publisher": "zicode",
                "engines": { "pluginApi": "^1.0.0" },
                "activationEvents": ["onView:articles.library"],
                "contributes": {
                    "activities": [{ "id": "articles", "title": "Articles", "order": 270 }],
                    "views": [
                        { "id": "articles.library", "activity": "articles", "location": "main", "title": "Articles" }
                    ],
                    "commands": [{ "id": "articles.open", "title": "Open Article Studio" }]
                },
                "permissions": {
                    "required": [{ "name": "network.fetch", "reason": "Publish to WeChat and upload the blog" }]
                }
            }),
            false,
            true,
        ),
    ]
}
