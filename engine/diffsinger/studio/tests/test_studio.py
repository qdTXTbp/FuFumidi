"""Isolated non-musical test fixtures, no GPU, no existing singer or user file access."""
from __future__ import annotations

from pathlib import Path
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import zipfile

import numpy as np
import soundfile as sf
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from studio import alignment, cli, companion, dataset, jobs, package, profiles, training, vocoder
from studio.prep_cache import take_cache
from studio.project import Job, StudioError, atomic, inside, put_json, read_json, sha


class Studio(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.source = self.home/'授权 录音'
        self.source.mkdir()
        self.work = self.home/'训练项目'
        self.opts = dict(source=str(self.source), workspace=str(self.work),
                         origin='synthetic test signals', authorized=True, language='en',
                         action='inspect', material='singing')

    def job(self, **opts):
        result = Job({**self.opts, **opts})
        result.start()
        return result

    def wav(self, name, hz=240., rate=44100, level=.2, sidecar=True):
        # Stationary oscillator to exercise periodicity, never a song.
        data = level*np.sin(np.arange(rate//2)*hz*2*np.pi/rate)
        f = self.source/(name + '.wav')
        sf.write(f, data, rate, subtype='PCM_16')
        if sidecar:
            f.with_suffix('.lab').write_text('0 5000000 a\n', encoding='utf-8')
        return f

    def test_english_word_final_consonants_are_not_sustain_targets(self):
        (self.home/'dictionary-en.txt').write_text(
            'sun\ts ah n\nme\tm iy\nlight\tl ay t\nlong\tl AO1 NG\n'
            'short\ten/sh en/ao en/r en/t\n', encoding='utf-8')
        package.make_dictionary(self.home, 'en')
        data = yaml.safe_load((self.home/'dsdict-en.yaml').read_text(encoding='utf-8'))
        kinds = {s['symbol']: s['type'] for s in data['symbols']}
        for vowel in ('SP', 'AP', 'ah', 'iy', 'ay', 'AO1', 'en/ao'):
            self.assertEqual(kinds[vowel], 'vowel', vowel)
        for consonant in ('s', 'n', 'm', 'l', 't', 'NG', 'en/sh', 'en/r', 'en/t'):
            self.assertEqual(kinds[consonant], 'consonant', consonant)
        self.assertEqual(data['entries'][0], {'grapheme': 'sun', 'phonemes': ['s', 'ah', 'n']})

    def test_dictionary_keeps_other_phonetic_conventions(self):
        for lang, word, phones in [('zh', 'ming', 'm ing'), ('en', 'custom', 'K nucleus')]:
            (self.home/f'dictionary-{lang}.txt').write_text(
                word + '\t' + phones + '\n', encoding='utf-8')
            package.make_dictionary(self.home, lang)
            data = yaml.safe_load((self.home/f'dsdict-{lang}.yaml').read_text(encoding='utf-8'))
            kinds = {s['symbol']: s['type'] for s in data['symbols']}
            self.assertEqual(kinds[phones.split()[0]], 'consonant')
            self.assertEqual(kinds[phones.split()[-1]], 'vowel')

    def test_denied_or_incomplete_source(self):
        self.wav('a')
        self.assertEqual(cli.run({**self.opts, 'authorized': False})['code'], 'UNAUTHORIZED')
        self.assertEqual(cli.run({**self.opts, 'origin': ''})['code'], 'UNAUTHORIZED')
        self.assertEqual(cli.run({**self.opts, 'language': '../bad'})['code'], 'BAD_LANGUAGE')
        self.assertEqual(cli.run({**self.opts, 'action': 'validate'})['code'], 'MISSING_BANK')

    def test_probe_requires_actual_loadable_modules_and_never_installs_onnxruntime(self):
        repo = self.home/'pinned'
        for name in ('scripts/binarize.py', 'scripts/train.py', 'scripts/export.py',
                     'configs/acoustic.yaml', 'configs/variance.yaml'):
            (repo/name).parent.mkdir(exist_ok=True, parents=True)
            (repo/name).touch()
        seen = []

        def load(name):
            seen.append(name)
            if name == 'onnxruntime':
                raise OSError('missing runtime DLL')

        with patch.object(cli.importlib.metadata, 'version', return_value='0.6.5'), \
                patch.object(cli.importlib, 'import_module', side_effect=load):
            job = self.job(action='probe', repo=str(repo))
            cli.probe(job)
        self.assertFalse(job.summary['ready'])
        self.assertEqual(job.summary['missing'], ['onnxruntime (OSError)'])
        self.assertIn('yaml', seen)
        self.assertNotIn('onnxsim', seen)

    def test_cancel_probe_before_loading_modules(self):
        job = self.job(action='probe', cancelFile=str(self.home/'cancel'))
        (self.home/'cancel').touch()
        with patch.object(cli.importlib, 'import_module') as load:
            with self.assertRaises(StudioError) as caught:
                cli.check_imports(job, [])
            self.assertEqual(caught.exception.code, 'CANCELLED')
            load.assert_not_called()

    def test_file_boundaries_and_lock(self):
        self.assertEqual(cli.run({**self.opts, 'workspace': str(self.source/'nested')})['code'], 'OVERLAP')
        self.assertEqual(cli.run({**self.opts, 'steps': -1})['code'], 'BAD_VALUE')
        self.assertEqual(cli.run({**self.opts, 'steps': True})['code'], 'BAD_VALUE')
        self.assertEqual(cli.run({**self.opts, 'target': 'vocoder'})['code'], 'BAD_TARGET')
        with self.assertRaises(StudioError):
            inside(self.work, '../unsafe')
        first = self.job()
        with first.lock():
            self.assertEqual(cli.run(self.opts)['code'], 'BUSY')

    def test_denied_material_and_recording_overrides(self):
        with (self.source/'recordings.csv').open('w', encoding='utf-8') as f:
            f.write('name,material,authorized,language\n')
            for n, kind in enumerate(['speech', 'mixed', 'reverb', 'choir', 'unknown', 'singing']):
                self.wav(kind, hz=200+20*n)
                f.write(f'{kind},{kind},true,en\n')
            self.wav('private', hz=330.)
            self.wav('other', hz=350.)
            f.write('private,singing,false,en\nother,singing,true,ja\n')
        result = cli.run(self.opts)
        self.assertTrue(result['ok'])
        stats = result['summary']
        self.assertEqual([stats[k] for k in ('accepted', 'rejected', 'review')], [1, 5, 2])
        self.assertFalse(stats['ready'])
        rows = {r['name']: r for r in read_json(Path(result['report']))['items']}
        self.assertFalse(rows['private']['authorized'])
        self.assertEqual(rows['other']['reason'], 'language_mismatch')
        self.assertNotIn('sha256', rows['speech'])

    def test_duplicate_clipping_sample_rate_and_corrupt_files(self):
        one = self.wav('a')
        shutil.copyfile(one, self.source/'b.wav')
        self.wav('clipped', level=1.1)
        self.wav('silent', level=0.)
        self.wav('low', rate=16000)
        (self.source/'corrupt.wav').write_bytes(b'RIFF')
        job = self.job()
        dataset.inspect(job)
        actual = {r.get('reason') for r in job.records['items']}
        self.assertEqual(actual, {None, 'level', 'clipping', 'duplicate_recording',
                                  'recording_format', 'unreadable_recording_or_label'})

    def test_auto_alignment_and_note_cache(self):
        paths = [self.wav('a', hz=230., sidecar=False), self.wav('b', hz=345., sidecar=False)]
        paths[0].with_suffix('.txt').write_text('a', encoding='utf-8')
        paths[1].with_suffix('.lab').write_text('i', encoding='utf-8')
        job = self.job(target='variance')
        _, passed = dataset.inspect(job)
        self.assertEqual(job.summary['autoAligned'], 2)
        self.assertEqual(job.summary['autoNotes'], 2)
        self.assertTrue(all(float(r['labels']['ph_dur']) == .5 for r in passed))
        self.assertTrue(all(r['labels']['note_dur'] == '0.500000000' for r in passed))
        again = self.job(target='variance')
        dataset.inspect(again)
        self.assertEqual(again.summary['alignmentCache'], 2)
        paths[0].with_suffix('.txt').write_text('u', encoding='utf-8')
        changed = self.job(target='variance')
        _, passed = dataset.inspect(changed)
        self.assertEqual(changed.summary['alignmentCache'], 1)
        self.assertEqual(passed[0]['labels']['ph_seq'], 'u')
        off = self.job(target='variance', autoAlign=False)
        dataset.inspect(off)
        self.assertEqual(off.summary['accepted'], 0)

    def test_never_guess_missing_lyrics_or_glides(self):
        times = np.arange(5, 500, 5)/1000.
        midi = np.linspace(55., 67., len(times))
        self.assertIsNone(alignment.notes_from_pitch((times, midi), .5))
        self.assertIsNone(alignment.vowel_alignment(['a', 'i'], (times, midi), .5))
        file = self.wav('take', sidecar=False)
        file.with_suffix('.txt').write_text('unknown text', encoding='utf-8')
        job = self.job()
        dataset.inspect(job)
        self.assertEqual(job.summary['review'], 1)
        dictionary = self.home/'phones.txt'
        dictionary.write_text('unknown\tk a\ntext\tt e\n')
        job = self.job(dictionary=str(dictionary))
        dataset.inspect(job)
        self.assertEqual(job.records['items'][0]['reason'], 'sofa_required')
        self.assertFalse(job.summary['ready'])

    def test_monotonic_sofa_decoder_rejects_skips(self):
        # Synthetic log likelihoods exercise the decoder, no pretrained SOFA claim.
        scores = np.full((30, 5), -12.)
        scores[:15, 1] = -.01
        scores[15:, 3] = -.01
        optional = np.array([True, False, True, False, True])
        edges = np.full(30, .01)
        edges[15] = .97
        path = alignment.monotone_path(scores, edges, optional, lambda: None)
        np.testing.assert_equal(path, [1]*15 + [3]*15)
        self.assertIsNone(alignment.monotone_path(scores[:1], edges[:1], optional, lambda: None))
        edges[10] = np.nan
        self.assertIsNone(alignment.monotone_path(scores, edges, optional, lambda: None))

    def test_grouped_holdout_and_rebuildable_cache(self):
        for i, name in enumerate(('takeA_1', 'takeA_2', 'takeB_1', 'takeB_2')):
            self.wav(name, hz=120.+i*53., rate=48000)
        before = {p.name: sha(p) for p in self.source.iterdir()}
        job = self.job()
        inspected = dataset.inspect(job)
        self.assertTrue(job.summary['ready'])
        self.assertEqual(job.summary['validationCount'], 2)
        by_group = {}
        for row in inspected[1]:
            self.assertEqual(by_group.setdefault(row['groupId'], row['split']), row['split'])
        raw = dataset.prepare(job, inspected, 32000)
        copies = sorted((raw/'wavs').glob('*.wav'))
        self.assertEqual(len(copies), 4)
        self.assertTrue(all(sf.info(p).samplerate == 32000 for p in copies))
        copies[0].write_bytes(b'corrupted')
        repeat = self.job()
        rebuilt = dataset.prepare(repeat, dataset.inspect(repeat), 32000)
        self.assertEqual(repeat.summary['cached'], 4)
        self.assertEqual(rebuilt, raw)
        self.assertEqual(sf.info(copies[0]).samplerate, 32000)
        self.assertEqual(before, {p.name: sha(p) for p in self.source.iterdir()})

    def test_reserved_groups_and_duplicate_audio_survive_repackaging(self):
        self.wav('learn', hz=220.)
        self.wav('validation', hz=250.)
        original = self.wav('held_1', hz=285.)
        self.wav('held_2', hz=290.)
        data, rate = sf.read(original, dtype='float32')
        repacked = self.wav('copy')
        sf.write(repacked, data, rate, subtype='FLOAT')
        self.assertNotEqual(sha(original), sha(repacked))
        (self.source/'recordings.csv').write_text(
            'name,groupId,split\nlearn,s1,train\nvalidation,s2,valid\nheld_1,held,test\n', encoding='utf-8')
        job = self.job()
        inspected = dataset.inspect(job)
        self.assertTrue(job.summary['ready'])
        self.assertEqual(job.summary['reserved'], 2)
        self.assertEqual(job.summary['trainSeconds'], .5)
        self.assertEqual(job.summary['validationSeconds'], .5)
        self.assertEqual(job.summary['seconds'], 1)
        rows = {r['name']: r for r in job.records['items']}
        self.assertEqual(rows['learn']['split'], 'train')
        self.assertEqual(rows['validation']['split'], 'valid')
        self.assertEqual(rows['copy']['reason'], 'copy_of_test_recording')
        self.assertEqual(rows['held_2']['status'], 'reserved')
        self.assertNotIn('labels', rows['held_1'])
        raw = dataset.prepare(job, inspected, 48000)
        outputs = sorted(p.stem for p in (raw/'wavs').glob('*.wav'))
        self.assertEqual(outputs, ['train_' + rows['learn']['sha256'][:24],
                                   'valid_' + rows['validation']['sha256'][:24]])

    def test_split_conflicts_and_validation_only_fail_closed(self):
        self.wav('part1')
        self.wav('part2', hz=321.)
        split = self.source/'recordings.csv'
        for rows in ['part1,g1,train\npart2,g1,test', 'part1,g1,bad']:
            split.write_text('name,groupId,split\n' + rows + '\n', encoding='utf-8')
            with self.assertRaises(StudioError) as err:
                dataset.inspect(self.job())
            self.assertEqual(err.exception.code, 'BAD_GROUPS')
        split.write_text('name,groupId,split\npart1,a,valid\npart2,b,valid\n', encoding='utf-8')
        job = self.job()
        dataset.inspect(job)
        self.assertFalse(job.summary['ready'])
        self.assertEqual(job.summary['trainCount'], 0)

    def test_companion_onnx_requires_embedded_weights_even_inside_branches(self):
        try:
            import onnx
        except ImportError:
            self.skipTest('requires the training ONNX environment')
        helper, tensor = onnx.helper, onnx.TensorProto
        value = helper.make_tensor_value_info('x', tensor.FLOAT, [1])
        output = helper.make_tensor_value_info('y', tensor.FLOAT, [1])
        node = helper.make_node('Identity', ['x'], ['y'])
        graph = helper.make_graph([node], 'stage', [value], [output])
        file = self.home/'companion.onnx'
        file.write_bytes(helper.make_model(graph).SerializeToString())
        companion._standalone_graph(file)
        extra = tensor(name='weight', data_type=tensor.FLOAT, data_location=tensor.EXTERNAL)
        extra.external_data.add(key='location', value='sidecar.bin')
        nested = helper.make_graph([], 'then_branch', [], [output], initializer=[extra])
        graph.node[0].attribute.append(helper.make_attribute('then_branch', nested))
        file.write_bytes(helper.make_model(graph).SerializeToString())
        with self.assertRaises(StudioError) as err:
            companion._standalone_graph(file)
        self.assertEqual(err.exception.code, 'COMPANION_GRAPH')

    def test_stale_cached_recording_does_not_hide_a_source_change(self):
        self.wav('a')
        self.wav('b', hz=321.)
        job = self.job()
        dataset.prepare(job, dataset.inspect(job), 32000)
        cache = next((self.work/'cache/pcm-32000').glob('*.sha256'))
        cache.write_bytes(bytes([0xFF])*64)
        repeat = self.job()
        dataset.prepare(repeat, dataset.inspect(repeat), 32000)
        self.assertEqual(cache.read_text('ascii'), sha(cache.with_suffix('.wav')))
        ready = dataset.inspect(self.job())
        self.wav('a', hz=300.)
        with self.assertRaises(StudioError) as err:
            dataset.prepare(repeat, ready, 32000)
        self.assertEqual(err.exception.code, 'SOURCE_CHANGED')

    def test_cache_does_not_claim_unrelated_records_or_changed_pcm(self):
        original = self.wav('a')
        cache = take_cache(self.job(action='prepare'))
        copied = self.work/'copy.wav'
        copied.write_bytes(b'keep prior dataset')
        pcm = cache.path('pcm-44100', sha(original) + '.wav')
        cache.save_pcm(pcm, original)
        self.assertTrue(cache.restore_pcm(pcm, copied, original.stat().st_size))
        self.assertEqual(sha(copied), sha(original))
        pcm.write_bytes(b'hand replaced take')
        self.assertFalse(cache.restore_pcm(pcm, copied, original.stat().st_size))
        cache.save_pcm(pcm, original)
        self.assertEqual(pcm.read_bytes(), b'hand replaced take')
        self.assertEqual(sha(copied), sha(original))
        foreign = cache.path('alignment', 'c'*64 + '.json')
        put_json(foreign, {'memo': 'not a cache entry'})
        cache.save_json(foreign, {'result': {}})
        self.assertEqual(read_json(foreign), {'memo': 'not a cache entry'})
        self.assertEqual(cache.job.summary['takeCacheSkipped'], 2)

    def test_cache_budget_protects_source_checkpoint_and_unknown_files(self):
        original = self.wav('a')
        expected = sha(original)
        checkpoint = self.work/'checkpoints'/'resume.ckpt'
        atomic(checkpoint, lambda out: out.write(b'resume'))
        first = take_cache(self.job(action='prepare'))
        pcm = first.path('pcm-44100', expected + '.wav')
        first.save_pcm(pcm, original)
        stale = time.time() - 10*86400
        for item in pcm.parent.iterdir():
            os.utime(item, (stale, stale))
        foreign = first.path('quality-v1', 'b'*64 + '.json')
        put_json(foreign, {'memo': 'unowned'})
        os.utime(foreign, (stale, stale))
        disabled = take_cache(self.job(action='prepare', takeCacheGiB=0))
        self.assertIsNone(disabled.path('pcm-44100', pcm.name))
        self.assertTrue(pcm.exists())
        cache = take_cache(self.job(action='prepare'))
        cache.limit = 1024  # Exercise pressure without allocating a gigabyte.
        dest = cache.path('quality-v1', 'c'*64 + '.json')
        cache.save_json(dest, {'levels': {}})
        self.assertTrue(dest.exists())
        self.assertFalse(pcm.exists())
        self.assertEqual(sha(original), expected)
        self.assertEqual(checkpoint.read_bytes(), b'resume')
        self.assertEqual(read_json(foreign), {'memo': 'unowned'})
        self.assertEqual(cache.used, dest.stat().st_size + foreign.stat().st_size)
        self.assertGreater(cache.job.summary['takeCacheFreed'], 0)

    def test_peak_disk_plan_uses_actual_mel_and_blocks_before_training_copies(self):
        self.wav('train')
        self.wav('valid', hz=331.)
        job = self.job()
        rows = dataset.inspect(job)[1]
        hp = {'audio_sample_rate': 48000, 'hop_size': 32, 'audio_num_mel_bins': 160}
        with patch('studio.project.shutil.disk_usage') as usage:
            usage.return_value.free = 1024**3
            with self.assertRaises(StudioError) as err:
                training.storage_plan(job, rows, hp)
        self.assertEqual(err.exception.code, 'NO_SPACE')
        s = job.summary
        self.assertGreaterEqual(s['recordingBytes'], 48000 * 8)
        self.assertGreaterEqual(s['featureBytes'], 1500 * 160 * 4)
        self.assertEqual(s['requiredBytes'],
                         s['recordingBytes'] + s['featureBytes'] + s['modelBytes'] + 64 * 1024**2)
        self.assertFalse((self.work/'datasets').exists())

    def test_changed_source_and_wrong_split(self):
        self.wav('alpha')
        self.wav('beta', hz=330.)
        job = self.job(groups={'alpha': 'same', 'beta': 'same'})
        with self.assertRaisesRegex(StudioError, 'independent'):
            dataset.prepare(job, dataset.inspect(job), 44100)
        job = self.job()
        ready = dataset.inspect(job)
        self.wav('alpha', hz=404.)
        with self.assertRaises(StudioError) as error:
            dataset.prepare(job, ready, 44100)
        self.assertEqual(error.exception.code, 'SOURCE_CHANGED')

    def test_htk_grid_and_text_are_distinct(self):
        f = self.wav('first').with_suffix('.lab')
        align = lambda: dataset.alignment(self.job(), self.source, 'first', {}, .5)
        self.assertEqual(align()[0]['ph_num'], '1')
        f.write_text('lyric only\n')
        self.assertEqual(align()[1], 'unaligned_lab')
        f.write_text('0 2000000 a\n2200000 5000000 i\n')
        self.assertEqual(align()[1], 'alignment_boundary')
        f.with_suffix('.TextGrid').write_text(
            'item [1]:\nname = "phones"\nxmin = 0\nxmax = 0.1\ntext = ""\n'
            'xmin = 0.1\nxmax = 0.5\ntext = "a"\n')
        self.assertEqual(align()[0]['ph_seq'], 'SP a')
        self.assertEqual(dataset.alignment(self.job(target='duration'), self.source, 'first', {}, .5)[1],
                         'word_alignment')

    def test_mfa_words_match_phones_and_speaker(self):
        path = self.source/'take.TextGrid'
        words = ('item [1]:\nname = "Solo - words"\nxmin = 0\nxmax = 0.1\ntext = ""\n'
                 'xmin = 0.1\nxmax = 0.5\ntext = "ba"\n')
        phones = ('item [2]:\nname = "Solo - phones"\nxmin = 0\nxmax = 0.1\ntext = ""\n'
                  'xmin = 0.1\nxmax = 0.25\ntext = "b"\n'
                  'xmin = 0.25\nxmax = 0.5\ntext = "a"\n')
        align = lambda: dataset.alignment(self.job(autoDuration=True), self.source, 'take', {}, .5)
        path.write_text(words + phones)
        self.assertEqual(align()[0]['ph_num'], '1 2')
        path.write_text(words.replace('0.1', '0.15') + phones)
        self.assertEqual(align()[1], 'word_alignment')
        path.write_text(words + phones.replace('Solo', 'Other'))
        self.assertEqual(align()[1], 'ambiguous_speaker')
        path.write_text(phones)
        self.assertEqual(align()[1], 'word_alignment')

    def test_invalid_label_sums_and_missing_notes(self):
        job = self.job(target='variance')
        row = dict(ph_seq='a', ph_dur='nan')
        align = lambda: dataset.alignment(job, self.source, 'x', row, .5)[1]
        self.assertEqual(align(), 'alignment_length')
        row.update(ph_dur='0.5', ph_num='1')
        self.assertEqual(align(), 'note_alignment')
        row.update(note_seq='C4', note_dur='0.5')
        self.assertFalse(align())

    def test_nonstandard_mel_contract_and_compatibility(self):
        hp = dict(audio_sample_rate=48000, hop_size=256, win_size=1024, fft_size=1024,
                  audio_num_mel_bins=80, fmin=40, fmax=16000, mel_base='e')
        spec = profiles.contract(hp)
        self.assertEqual(spec['sample_rate'], 48000)
        with self.assertRaises(StudioError):
            profiles.contract({**hp, 'fmax': 24999})
        folder = self.home/'model'
        folder.mkdir()
        (folder/'model.onnx').write_bytes(b'placeholder')
        job = self.job(vocoder=str(folder))
        path = folder/'vocoder.yaml'
        path.write_text(yaml.safe_dump({**spec, 'mel_base': '10'}))
        profiles.check_vocoder(job, spec)
        wrong = folder/'other.onnx'
        wrong.write_bytes(b'other')
        with self.assertRaises(StudioError) as mismatch:
            profiles.check_vocoder(self.job(vocoder=str(wrong)), spec)
        self.assertEqual(mismatch.exception.code, 'VOCODER_MISMATCH')
        path.write_text(yaml.safe_dump({**spec, 'hop_size': 128}))
        with self.assertRaises(StudioError) as exc:
            profiles.check_vocoder(job, spec)
        self.assertEqual(exc.exception.code, 'VOCODER_MISMATCH')

    def test_explicit_dictionary_no_invented_breath(self):
        job = self.job()
        job.summary.update(phones=['a', 'SP'])
        with self.assertRaises(StudioError) as captured:
            profiles.dictionary(job, {}, self.work/'raw')
        self.assertEqual(captured.exception.code, 'PHONEME_COVERAGE')
        args = {'merged_phoneme_groups': [['AP', 'SP']]}
        self.assertTrue(profiles.dictionary(job, args, self.work/'raw'))
        self.assertEqual(Path(args['dictionaries']['en']).read_text(), 'a\ta\n')

    def test_checkpoint_integrity_recovery_and_fingerprint(self):
        job = self.job()
        active = self.home/'active'
        active.mkdir()
        target = self.work/'checkpoints/acoustic/run'
        sync = jobs.checkpoint_archiver(job, active, target)
        put_json(target/'state.json', {'fingerprint': 'matched'})
        bad = active/'model_ckpt_steps_6.ckpt'
        bad.write_bytes(b'PK')
        for i in range(1, 6):
            with zipfile.ZipFile(active/f'model_ckpt_steps_{i}.ckpt', 'w') as z:
                z.writestr('test/data.pkl', b'placeholder')
            sync()
        self.assertEqual(sorted(i for i, _ in jobs.list_ckpts(target)), [3, 4, 5])
        self.assertFalse((target/bad.name).exists())
        self.assertEqual(training.restore(job, 'acoustic', 'different'), (0, None))
        self.assertEqual(training.restore(job, 'duration', 'matched'), (0, None))
        step, file = training.restore(job, 'acoustic', 'matched')
        self.assertEqual(step, 5)
        file.write_bytes(b'bad checksum')
        self.assertEqual(training.restore(job, 'acoustic', 'matched')[0], 4)
        self.assertIn('corrupt_checkpoint_5', job.summary['warnings'])
        resumed = self.home/'resumed'
        jobs.checkpoint_archiver(job, active, resumed, restored_step=5)()
        self.assertEqual(list(resumed.glob('*.ckpt')), [])

    def test_checkpoint_target_and_interrupted_publication(self):
        job = self.job()
        folder = self.work/'checkpoints/acoustic/run'
        folder.mkdir(parents=True)
        put_json(folder/'state.json', {'target': 'duration', 'fingerprint': 'same'})
        src = self.home/'model_ckpt_steps_1.ckpt'
        with zipfile.ZipFile(src, 'w') as stream:
            stream.writestr('torch/data.pkl', b'ok')
        dest = folder/src.name
        jobs.publish_checkpoint(job, src, dest, 1)
        self.assertEqual(training.restore(job, 'acoustic', 'same'), (0, None))
        saved = sha(dest)
        with zipfile.ZipFile(src, 'w') as stream:
            stream.writestr('torch/data.pkl', b'replacement')
        with patch.object(job, 'check', side_effect=[None, StudioError('CANCELLED', 'cancel')]):
            with self.assertRaises(StudioError):
                jobs.publish_checkpoint(job, src, dest, 1)
        self.assertEqual(sha(dest), saved)
        self.assertEqual(jobs.latest(job, folder), (1, dest))
        self.assertEqual(list(folder.glob('*.part')), [])

    def test_stale_windows_file_size_while_checkpoint_is_open(self):
        job = self.job()
        active = self.home/'active'
        active.mkdir()
        path = active/'model_ckpt_steps_2.ckpt'
        with zipfile.ZipFile(path, 'w') as blob:
            blob.writestr('torch/data.pkl', b'isolated')
        target = self.work/'checkpoints/vocoder/run'
        real_stat = Path.stat

        def stale(p, *args, **kwargs):
            result = real_stat(p, *args, **kwargs)
            if p == path:
                result = type(result)((*result[:6], 0, *result[7:]))
            return result

        with patch.object(Path, 'stat', stale):
            jobs.checkpoint_archiver(job, active, target)()
        dest = target/path.name
        data = read_json(dest.with_suffix('.json'))
        self.assertEqual(data['size'], len(path.read_bytes()))
        data['size'] = 0
        put_json(dest.with_suffix('.json'), data)
        self.assertEqual(jobs.latest(job, target), (2, dest))
        self.assertIn('recovered_size_2', job.summary['warnings'])
        dest.write_bytes(b'not a zip')
        data['sha256'] = sha(dest)
        put_json(dest.with_suffix('.json'), data)
        self.assertEqual(jobs.latest(job, target), (0, None))

    def test_diagnostic_status_survives_resume_and_finetune(self):
        model = self.work/'checkpoints/acoustic/run/model_ckpt_steps_2.ckpt'
        model.parent.mkdir(parents=True)
        model.write_bytes(b'example')
        put_json(model.with_suffix('.json'), {'step': 2, 'size': 7, 'sha256': sha(model)})
        put_json(model.with_name('state.json'), {
            'target': 'acoustic', 'binary': 'a', 'fingerprint': 'fg', 'diagnostic': True,
        })
        first = self.job()
        self.assertEqual(training.restore(first, 'acoustic', 'fg'), (2, model))
        self.assertTrue(first.records['diagnostic'])
        second = self.job(mode='finetune')
        second.select_base(model)
        self.assertIn('diagnostics_only', second.summary['warnings'])
        self.assertFalse(second.summary['installable'])
        model.write_bytes(b'changed')
        with self.assertRaises(StudioError) as err:
            second.select_base(model)
        self.assertEqual(err.exception.code, 'BAD_CHECKPOINT')

    def test_verified_studio_receipt_and_local_grapheme(self):
        bank = self.home/'bank'
        bank.mkdir()
        job = self.job(language='zh')
        path = bank/'dictionary-zh.txt'
        path.write_text('SP\tSP\n吧\tb a\n啊\ta\n', encoding='utf-8')
        self.assertEqual(package.sample_lyric(bank, 'zh', ['a', 'b']), ('啊', 'a'))
        put_json(bank/'studio-manifest.json', {'schema': 1, 'kind': 'acoustic', 'language': 'zh',
                 'diagnostic': True, 'files': {path.name: sha(path)}})
        package.check_manifest(job, bank)
        self.assertIn('diagnostics_only', job.summary['warnings'])
        path.write_bytes(b'x')
        with self.assertRaises(StudioError) as error:
            package.check_manifest(job, bank)
        self.assertEqual(error.exception.code, 'HASH_MISMATCH')

    def test_cancel_child_and_atomic_write(self):
        marker = self.home/'cancel.marker'
        job = self.job(cancelFile=str(marker))
        data = self.work/'state'
        data.write_bytes(b'intact')

        def interrupted(f):
            f.write(b'partial')
            raise OSError('interrupted')
        with self.assertRaises(OSError):
            atomic(data, interrupted)
        self.assertEqual(data.read_bytes(), b'intact')
        self.assertFalse(list(self.work.glob('*.part')))
        trigger = threading.Timer(.5, marker.touch)
        trigger.start()
        try:
            start = time.monotonic()
            with self.assertRaises(StudioError) as error:
                jobs.execute(job, self.home, 'test-cancel', ['-c', 'import time;time.sleep(30)'])
            self.assertLess(time.monotonic()-start, 12)
            self.assertEqual(error.exception.code, 'CANCELLED')
        finally:
            trigger.cancel()
        self.assertTrue(cli.run({**self.opts, 'cancelFile': str(marker)})['cancelled'])

    def test_out_of_space_and_missing_vocoder_repo(self):
        job = self.job(mode='vocoder')
        with self.assertRaises(StudioError) as error:
            vocoder.run_vocoder(job)
        self.assertEqual(error.exception.code, 'NO_VOCODER_CHECKOUT')
        with patch('studio.project.shutil.disk_usage') as usage:
            usage.return_value.free = 1
            with self.assertRaises(StudioError) as error:
                job.free(1024)
            self.assertEqual(error.exception.code, 'NO_SPACE')


if __name__ == '__main__':
    unittest.main()
