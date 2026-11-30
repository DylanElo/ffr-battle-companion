import runpy
import unittest
from pathlib import Path


exporter = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'tools/export-installed-catalog.py'))
native = {'ID': 1013, 'Name': {'table': 'ST_Name', 'key': 'Heal'},
          'Description': '回復の説明', 'equipCost': 1}
stock = {'name': 'Heal', 'desc': 'Restore HP.'}


def resolve(value, fallback=''):
    return '回復' if isinstance(value, dict) else value


class InstalledExportTextTest(unittest.TestCase):
    def project(self, row, original=native, bundled=stock):
        return exporter['ability_fields']('HealRow', row, original, bundled, resolve)

    def test_changed_cost_keeps_both_stock_translations(self):
        self.assertEqual(self.project({**native, 'equipCost': 6}),
                         {'id': 1013, 'row': 'HealRow', 'name': 'Heal', 'desc': 'Restore HP.', 'equipCost': 6})

    def test_changed_reference_or_literal_is_preserved_field_by_field(self):
        edited = self.project({**native, 'Name': {'table': 'Custom', 'key': 'Heal'}})
        self.assertEqual((edited['name'], edited['desc']), ('回復', 'Restore HP.'))
        for custom in ['Custom description.', '独自の説明', '']:
            edited = self.project({**native, 'Description': custom})
            self.assertEqual((edited['name'], edited['desc']), ('Heal', custom))

    def test_new_rows_and_already_localized_text_keep_the_installed_display(self):
        added = self.project({**native, 'ID': 9000}, original={}, bundled={})
        self.assertEqual((added['name'], added['desc']), ('回復', '回復の説明'))
        english = {**native, 'Description': 'Native English.'}
        self.assertEqual(self.project(english, original=english)['desc'], 'Native English.')

    def test_missing_translation_keeps_the_installed_display(self):
        for unavailable in ['', '別の日本語']:
            self.assertEqual(self.project(native, bundled={'desc': unavailable})['desc'], '回復の説明')

    def test_documented_blank_translation_hides_unchanged_placeholder_only(self):
        bundled = {'desc': '', 'nativeText': {'desc': native['Description']}}
        self.assertEqual(self.project(native, bundled=bundled)['desc'], '')
        self.assertEqual(self.project({**native, 'Description': '個別説明'}, bundled=bundled)['desc'], '個別説明')
        bundled['nativeText'] = {'desc': '別の説明'}
        self.assertEqual(self.project(native, bundled=bundled)['desc'], native['Description'])

    def test_namespace_ftext_uses_localization_then_the_literal_source(self):
        ref = {'ns': 'DT_SkillData', 'key': 'Example_description', 'text': 'Inline custom description'}
        loc = {'DT_SkillData': {'Example_description': 'Localized description'}}
        self.assertEqual(exporter['localized_text'](loc, set(), ref), 'Localized description')
        self.assertEqual(exporter['localized_text']({}, set(), ref), 'Inline custom description')
        loc['DT_SkillData']['Example_description'] = ''
        self.assertEqual(exporter['localized_text'](loc, set(), ref), '')

    def test_unchanged_native_description_token_uses_its_bundled_blank(self):
        for ident in (501620, 900000):
            ref = {'ns': 'DT_SkillData', 'key': 'Example_description', 'text': f'SkillDescription{ident}'}
            original = {**native, 'ID': ident, 'Description': ref}
            resolve_local = lambda value, fallback='': exporter['localized_text']({}, set(), value, fallback)
            def description(row):
                return exporter['ability_fields']('Example', row, original, {'desc': ''}, resolve_local)['desc']
            self.assertEqual(description({**original, 'equipCost': 4}), '')
            self.assertEqual(description({**original, 'Description': {**ref, 'text': '独自の説明'}}), '独自の説明')
