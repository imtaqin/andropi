import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent/agent_controller.dart';
import '../agent/endpoints.dart';
import 'i18n.dart';
import 'kit.dart';
import 'theme.dart';

const apiLabels = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
  'mistral-conversations': 'Mistral',
};

/// Custom endpoints: any OpenAI-, Anthropic- or Gemini-compatible server, by base URL.
class EndpointsScreen extends StatefulWidget {
  const EndpointsScreen({super.key, required this.agent});
  final AgentController agent;

  @override
  State<EndpointsScreen> createState() => _EndpointsScreenState();
}

class _EndpointsScreenState extends State<EndpointsScreen> {
  List<Endpoint> endpoints = const [];
  List<EndpointPreset> presets = const [];
  bool loading = true;

  AgentController get agent => widget.agent;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await agent.endpoints.list();
      if (!mounted) return;
      setState(() {
        endpoints = r.endpoints;
        presets = r.presets;
        loading = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() => loading = false);
        _snack('$e');
      }
    }
  }

  void _snack(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  Future<void> _edit({Endpoint? existing, EndpointPreset? preset}) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => EndpointEditor(agent: agent, existing: existing, preset: preset),
      ),
    );
    if (changed == true) {
      await _load();
      await agent.refreshProviders().catchError((_) {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(
        title: Text(tr('Custom endpoints')),
        actions: [
          IconButton(tooltip: tr('Add endpoint'), onPressed: () => _edit(), icon: const Icon(LucideIcons.plus)),
        ],
      ),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                Text(
                  tr('Use any server that speaks the OpenAI, Anthropic or Gemini API: a proxy, a gateway, '
                      'a provider pi does not list, or your own deployment. Its models show up in the model picker.'),
                  style: text.bodyMedium?.copyWith(color: p.muted),
                ),
                if (endpoints.isNotEmpty) ...[
                  SectionLabel(tr('Your endpoints')),
                  SettingsGroup(
                    children: [
                      for (final e in endpoints)
                        SettingsRow(
                          leading: BrandTile(id: e.id, size: 36),
                          title: e.name,
                          subtitle: '${Uri.tryParse(e.baseUrl)?.host ?? e.baseUrl} · ${e.models.length} '
                              '${e.models.length == 1 ? tr('model') : tr('models')}',
                          onTap: () => _edit(existing: e),
                        ),
                    ],
                  ),
                ],
                SectionLabel(tr('Add an endpoint')),
                SettingsGroup(
                  children: [
                    for (final pr in presets)
                      SettingsRow(
                        icon: pr.generic ? LucideIcons.server : null,
                        leading: pr.generic ? null : BrandTile(id: pr.id, size: 36),
                        color: p.accent,
                        title: pr.generic ? tr(pr.name) : pr.name,
                        subtitle: pr.generic ? apiLabels[pr.api] : Uri.tryParse(pr.baseUrl)?.host,
                        onTap: () => _edit(preset: pr),
                      ),
                  ],
                ),
              ],
            ),
    );
  }
}

class _Pair {
  _Pair(String k, String v) : key = TextEditingController(text: k), value = TextEditingController(text: v);
  final TextEditingController key;
  final TextEditingController value;
  void dispose() {
    key.dispose();
    value.dispose();
  }
}

/// Full-screen form for one endpoint: connection, headers and the models to offer.
class EndpointEditor extends StatefulWidget {
  const EndpointEditor({super.key, required this.agent, this.existing, this.preset});
  final AgentController agent;
  final Endpoint? existing;
  final EndpointPreset? preset;

  @override
  State<EndpointEditor> createState() => _EndpointEditorState();
}

class _EndpointEditorState extends State<EndpointEditor> {
  late final TextEditingController name;
  late final TextEditingController baseUrl;
  final apiKey = TextEditingController();
  final manual = TextEditingController();
  final filter = TextEditingController();
  late String api;
  final headers = <_Pair>[];
  bool showKey = false;

  /// Every model we know of, fetched or typed, and which ones are offered.
  final models = <String, EndpointModel>{};
  final selected = <String>{};
  bool fetching = false;
  bool saving = false;
  String? problem;

  AgentController get agent => widget.agent;
  bool get editing => widget.existing != null;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    final pr = widget.preset;
    name = TextEditingController(text: e?.name ?? (pr == null || pr.generic ? '' : pr.name));
    baseUrl = TextEditingController(text: e?.baseUrl ?? pr?.baseUrl ?? '');
    api = e?.api ?? pr?.api ?? 'openai-completions';
    for (final kv in (e?.headers ?? const <String, String>{}).entries) {
      headers.add(_Pair(kv.key, kv.value));
    }
    for (final m in e?.models ?? const <EndpointModel>[]) {
      models[m.id] = m;
      selected.add(m.id);
    }
  }

  @override
  void dispose() {
    for (final c in [name, baseUrl, apiKey, manual, filter]) {
      c.dispose();
    }
    for (final h in headers) {
      h.dispose();
    }
    super.dispose();
  }

  Map<String, String> get _headers => {
    for (final h in headers)
      if (h.key.text.trim().isNotEmpty && h.value.text.trim().isNotEmpty) h.key.text.trim(): h.value.text.trim(),
  };

  Future<void> _fetch() async {
    if (baseUrl.text.trim().isEmpty) {
      setState(() => problem = tr('Enter the base URL first.'));
      return;
    }
    setState(() {
      fetching = true;
      problem = null;
    });
    try {
      final list = await agent.endpoints.fetchModels(
        endpointId: widget.existing?.id,
        api: api,
        baseUrl: baseUrl.text.trim(),
        apiKey: apiKey.text.trim(),
        headers: _headers,
      );
      if (!mounted) return;
      setState(() {
        for (final m in list) {
          // Keep what the user set on models they already had.
          models.putIfAbsent(m.id, () => m);
        }
        // A short list is probably all wanted; a long one is for picking.
        if (selected.isEmpty && list.length <= 12) selected.addAll(list.map((m) => m.id));
        if (list.isEmpty) problem = tr('The endpoint returned no models. Add model ids by hand below.');
      });
    } catch (e) {
      if (mounted) setState(() => problem = '$e'.replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => fetching = false);
    }
  }

  void _addManual() {
    final id = manual.text.trim();
    if (id.isEmpty) return;
    setState(() {
      models.putIfAbsent(id, () => EndpointModel(id: id));
      selected.add(id);
      manual.clear();
    });
  }

  Future<void> _save({bool thenTest = true}) async {
    if (name.text.trim().isEmpty) {
      setState(() => problem = tr('Give the endpoint a name.'));
      return;
    }
    if (selected.isEmpty) {
      setState(() => problem = tr('Pick at least one model, or add one by id.'));
      return;
    }
    setState(() {
      saving = true;
      problem = null;
    });
    try {
      final id = await agent.endpoints.save({
        'id': ?widget.existing?.id,
        'name': name.text.trim(),
        'api': api,
        'baseUrl': baseUrl.text.trim(),
        'apiKey': apiKey.text.trim(),
        'headers': _headers,
        'models': [
          for (final m in models.values)
            if (selected.contains(m.id)) m.toJson(),
        ],
      });
      if (!mounted) return;
      if (thenTest) {
        final first = models.values.firstWhere((m) => selected.contains(m.id));
        final r = await agent.endpoints.test(id, first.id);
        if (!mounted) return;
        await showDialog<void>(
          context: context,
          builder: (context) => AlertDialog(
            icon: Icon(
              r.ok ? LucideIcons.circleCheck : LucideIcons.circleAlert,
              color: r.ok ? context.palette.success : context.palette.danger,
            ),
            title: Text(r.ok ? tr('Connected') : tr('Saved, but the test failed')),
            content: Text(
              r.ok ? '${first.id} ${tr('replied in')} ${r.ms} ms: "${r.text}"' : r.text,
              style: TextStyle(fontFamily: r.ok ? null : mono, fontSize: r.ok ? null : 12.5),
            ),
            actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('OK'))],
          ),
        );
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => problem = '$e'.replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> _delete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr('Remove endpoint?')),
        content: Text('"${widget.existing!.name}" ${tr('and its models will be removed from pi.')}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(tr('Cancel'))),
          TextButton(onPressed: () => Navigator.pop(context, true), child: Text(tr('Remove'))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await agent.endpoints.delete(widget.existing!.id);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => problem = '$e');
    }
  }

  Future<void> _tuneModel(EndpointModel m) async {
    final ctx = TextEditingController(text: m.contextWindow?.toString() ?? '');
    var vision = m.vision;
    var reasoning = m.reasoning;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, set) => Padding(
          padding: EdgeInsets.fromLTRB(20, 0, 20, 24 + MediaQuery.viewInsetsOf(sheet).bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(m.id, style: Theme.of(sheet).textTheme.titleMedium?.copyWith(fontFamily: mono)),
              const SizedBox(height: 12),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(tr('Reads images')),
                value: vision,
                onChanged: (v) => set(() => vision = v),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(tr('Thinking / reasoning')),
                value: reasoning,
                onChanged: (v) => set(() => reasoning = v),
              ),
              TextField(
                controller: ctx,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(labelText: tr('Context window (tokens)'), hintText: '128000'),
              ),
            ],
          ),
        ),
      ),
    );
    setState(() {
      m.vision = vision;
      m.reasoning = reasoning;
      m.contextWindow = int.tryParse(ctx.text.trim());
    });
    ctx.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final q = filter.text.trim().toLowerCase();
    final all = models.values.toList()
      ..sort((a, b) {
        final s = (selected.contains(b.id) ? 1 : 0) - (selected.contains(a.id) ? 1 : 0);
        return s != 0 ? s : a.id.compareTo(b.id);
      });
    final shown = all.where((m) => q.isEmpty || m.id.toLowerCase().contains(q)).take(200).toList();
    final keyUrl = widget.preset?.keyUrl;

    return Scaffold(
      appBar: AppBar(
        title: Text(editing ? widget.existing!.name : tr('New endpoint')),
        actions: [
          if (editing) IconButton(tooltip: tr('Remove'), onPressed: _delete, icon: const Icon(LucideIcons.trash2, size: 20)),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 120),
        children: [
          TextField(
            controller: name,
            decoration: InputDecoration(labelText: tr('Name'), hintText: 'My proxy'),
          ),
          const SizedBox(height: 14),
          DropdownButtonFormField<String>(
            initialValue: api,
            decoration: InputDecoration(labelText: tr('API type')),
            items: [for (final e in apiLabels.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: (v) => setState(() => api = v ?? api),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: baseUrl,
            autocorrect: false,
            keyboardType: TextInputType.url,
            style: const TextStyle(fontFamily: mono, fontSize: 13.5),
            decoration: InputDecoration(
              labelText: tr('Base URL'),
              hintText: switch (api) {
                'anthropic-messages' => 'https://api.example.com',
                'google-generative-ai' => 'https://example.com/v1beta',
                _ => 'https://api.example.com/v1',
              },
              helperText: tr('Without /chat/completions at the end.'),
            ),
          ),
          const SizedBox(height: 14),
          TextField(
            controller: apiKey,
            autocorrect: false,
            obscureText: !showKey,
            style: const TextStyle(fontFamily: mono, fontSize: 13.5),
            decoration: InputDecoration(
              labelText: tr('API key'),
              hintText: editing && widget.existing!.hasKey ? tr('Saved. Leave empty to keep it.') : tr('Optional for open proxies'),
              suffixIcon: IconButton(
                onPressed: () => setState(() => showKey = !showKey),
                icon: Icon(showKey ? LucideIcons.eyeOff : LucideIcons.eye, size: 18),
              ),
            ),
          ),
          if (keyUrl != null)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                style: TextButton.styleFrom(padding: EdgeInsets.zero),
                onPressed: () => agent.client.openUrl(keyUrl),
                icon: const Icon(LucideIcons.externalLink, size: 14),
                label: Text(tr('Get a key')),
              ),
            ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(child: Text(tr('Extra headers'), style: text.titleSmall)),
              TextButton.icon(
                onPressed: () => setState(() => headers.add(_Pair('', ''))),
                icon: const Icon(LucideIcons.plus, size: 14),
                label: Text(tr('Add')),
              ),
            ],
          ),
          for (final h in headers)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(
                children: [
                  Expanded(
                    flex: 2,
                    child: TextField(
                      controller: h.key,
                      autocorrect: false,
                      style: const TextStyle(fontFamily: mono, fontSize: 13),
                      decoration: const InputDecoration(hintText: 'X-Header', isDense: true),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    flex: 3,
                    child: TextField(
                      controller: h.value,
                      autocorrect: false,
                      style: const TextStyle(fontFamily: mono, fontSize: 13),
                      decoration: const InputDecoration(hintText: 'value', isDense: true),
                    ),
                  ),
                  IconButton(
                    onPressed: () => setState(() {
                      headers.remove(h);
                      h.dispose();
                    }),
                    icon: Icon(LucideIcons.x, size: 16, color: p.muted),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 18),
          Row(
            children: [
              Expanded(
                child: Text(
                  '${tr('Models')}${models.isEmpty ? '' : ' · ${selected.length}/${models.length}'}',
                  style: text.titleMedium,
                ),
              ),
              FilledButton.tonalIcon(
                onPressed: fetching ? null : _fetch,
                icon: fetching
                    ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(LucideIcons.refreshCw, size: 15),
                label: Text(tr('Fetch models')),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: manual,
                  autocorrect: false,
                  style: const TextStyle(fontFamily: mono, fontSize: 13),
                  onSubmitted: (_) => _addManual(),
                  decoration: InputDecoration(hintText: tr('Add a model id'), isDense: true),
                ),
              ),
              IconButton(onPressed: _addManual, icon: const Icon(LucideIcons.plus, size: 18)),
            ],
          ),
          if (models.length > 8) ...[
            const SizedBox(height: 8),
            TextField(
              controller: filter,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                hintText: tr('Filter models'),
                isDense: true,
                prefixIcon: const Icon(LucideIcons.search, size: 16),
              ),
            ),
            Row(
              children: [
                TextButton(
                  onPressed: () => setState(() => selected.addAll(shown.map((m) => m.id))),
                  child: Text(tr('Select shown')),
                ),
                TextButton(onPressed: () => setState(selected.clear), child: Text(tr('Clear'))),
              ],
            ),
          ],
          for (final m in shown)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              value: selected.contains(m.id),
              onChanged: (v) => setState(() => v == true ? selected.add(m.id) : selected.remove(m.id)),
              title: Text(m.id, style: const TextStyle(fontFamily: mono, fontSize: 13)),
              subtitle: Text(
                [
                  if (m.contextWindow != null) '${(m.contextWindow! / 1000).round()}K ${tr('context')}',
                  if (m.vision) tr('images'),
                  if (m.reasoning) tr('thinking'),
                ].join(' · ').ifEmpty(tr('Tap the dial to set details')),
                style: text.bodySmall,
              ),
              secondary: IconButton(
                tooltip: tr('Details'),
                onPressed: () => _tuneModel(m),
                icon: Icon(LucideIcons.slidersHorizontal, size: 16, color: p.muted),
              ),
            ),
          if (all.length > shown.length)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text('${all.length - shown.length} ${tr('more; filter to find them.')}', style: text.bodySmall),
            ),
          if (problem != null) ...[
            const SizedBox(height: 14),
            Text(problem!, style: text.bodySmall?.copyWith(color: p.danger)),
          ],
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 12),
          child: PrimaryButton(label: tr('Save and test'), icon: LucideIcons.plugZap, busy: saving, onPressed: saving ? null : _save),
        ),
      ),
    );
  }
}

extension on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

/// Sheet for pointing a built-in provider at a proxy.
Future<bool> showBaseUrlSheet(BuildContext context, AgentController agent, String providerId, String providerName,
    {String? current, String? original}) async {
  final controller = TextEditingController(text: current ?? '');
  final result = await showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    builder: (sheet) => Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, 24 + MediaQuery.viewInsetsOf(sheet).bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('$providerName · ${tr('Base URL')}', style: Theme.of(sheet).textTheme.titleLarge),
          const SizedBox(height: 6),
          Text(
            tr('Send this provider\'s requests through a proxy or gateway. Models and sign-in stay the same.'),
            style: Theme.of(sheet).textTheme.bodySmall,
          ),
          const SizedBox(height: 16),
          TextField(
            controller: controller,
            autofocus: true,
            autocorrect: false,
            keyboardType: TextInputType.url,
            style: const TextStyle(fontFamily: mono, fontSize: 13.5),
            decoration: InputDecoration(labelText: tr('Base URL'), hintText: original ?? 'https://'),
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              if (current != null)
                TextButton(onPressed: () => Navigator.pop(sheet, ''), child: Text(tr('Use default'))),
              const Spacer(),
              FilledButton(onPressed: () => Navigator.pop(sheet, controller.text.trim()), child: Text(tr('Save'))),
            ],
          ),
        ],
      ),
    ),
  );
  controller.dispose();
  if (result == null) return false;
  try {
    await agent.endpoints.setBaseUrl(providerId, result);
    await agent.refreshProviders();
    return true;
  } catch (e) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    return false;
  }
}
