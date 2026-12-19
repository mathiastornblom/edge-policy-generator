package main

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

// Microsoft ships the Edge policy templates as a cabinet (.cab) file that holds
// MicrosoftEdgePolicyTemplates.zip. Go has no cabinet reader, so this is a small
// one that handles what Microsoft uses: uncompressed or MSZIP folders.

// cabFile is one file inside a cabinet.
type cabFile struct {
	Name   string
	Size   uint32
	Offset uint32 // uncompressed offset inside its folder
	Folder uint16
}

// extractCab returns the contents of the first file in the cabinet whose name
// matches want (or the first file if want is empty), with its name.
func extractCab(cab []byte, want func(name string) bool) (string, []byte, error) {
	if len(cab) < 36 || string(cab[:4]) != "MSCF" {
		return "", nil, errors.New("not a cabinet file")
	}
	le := binary.LittleEndian
	coffFiles := le.Uint32(cab[16:])
	nFolders := int(le.Uint16(cab[26:]))
	nFiles := int(le.Uint16(cab[28:]))
	flags := le.Uint16(cab[30:])
	off := 36
	var cbFolderRes, cbDataRes int
	if flags&0x0004 != 0 { // reserve fields present
		if len(cab) < off+4 {
			return "", nil, errors.New("truncated cabinet header")
		}
		cbHeaderRes := int(le.Uint16(cab[off:]))
		cbFolderRes, cbDataRes = int(cab[off+2]), int(cab[off+3])
		off += 4 + cbHeaderRes
	}
	if flags&0x0001 != 0 || flags&0x0002 != 0 {
		return "", nil, errors.New("multi-part cabinets are not supported")
	}
	type folder struct {
		start  uint32
		blocks int
		typ    uint16
	}
	folders := make([]folder, nFolders)
	for i := range folders {
		if len(cab) < off+8 {
			return "", nil, errors.New("truncated folder table")
		}
		folders[i] = folder{le.Uint32(cab[off:]), int(le.Uint16(cab[off+4:])), le.Uint16(cab[off+6:])}
		off += 8 + cbFolderRes
	}
	files := make([]cabFile, 0, nFiles)
	off = int(coffFiles)
	for i := 0; i < nFiles; i++ {
		if len(cab) < off+16 {
			return "", nil, errors.New("truncated file table")
		}
		f := cabFile{Size: le.Uint32(cab[off:]), Offset: le.Uint32(cab[off+4:]), Folder: le.Uint16(cab[off+8:])}
		end := bytes.IndexByte(cab[off+16:], 0)
		if end < 0 {
			return "", nil, errors.New("bad file name in cabinet")
		}
		f.Name = string(cab[off+16 : off+16+end])
		off += 16 + end + 1
		files = append(files, f)
	}
	for _, f := range files {
		if want != nil && !want(f.Name) {
			continue
		}
		if int(f.Folder) >= len(folders) {
			return "", nil, fmt.Errorf("%s: bad folder index", f.Name)
		}
		fo := folders[f.Folder]
		data, err := readCabFolder(cab, int(fo.start), fo.blocks, fo.typ, cbDataRes, int64(f.Offset)+int64(f.Size))
		if err != nil {
			return "", nil, fmt.Errorf("%s: %w", f.Name, err)
		}
		if int64(len(data)) < int64(f.Offset)+int64(f.Size) {
			return "", nil, fmt.Errorf("%s: cabinet data is shorter than the file", f.Name)
		}
		return f.Name, data[f.Offset : f.Offset+f.Size], nil
	}
	return "", nil, errors.New("file not found in cabinet")
}

// readCabFolder decompresses a folder's data blocks until it has at least limit bytes.
func readCabFolder(cab []byte, off, blocks int, typ uint16, cbDataRes int, limit int64) ([]byte, error) {
	le := binary.LittleEndian
	var out bytes.Buffer
	for i := 0; i < blocks && int64(out.Len()) < limit; i++ {
		if len(cab) < off+8 {
			return nil, errors.New("truncated data block")
		}
		cb := int(le.Uint16(cab[off+4:]))
		off += 8 + cbDataRes
		if len(cab) < off+cb {
			return nil, errors.New("truncated data block")
		}
		block := cab[off : off+cb]
		off += cb
		switch typ & 0x000f {
		case 0: // stored
			out.Write(block)
		case 1: // MSZIP: "CK" then a deflate stream that may use the previous 32 KB as dictionary
			if len(block) < 2 || block[0] != 'C' || block[1] != 'K' {
				return nil, errors.New("bad MSZIP block")
			}
			b := out.Bytes()
			dict := b[max(0, len(b)-32768):]
			r := flate.NewReaderDict(bytes.NewReader(block[2:]), dict)
			if _, err := io.Copy(&out, io.LimitReader(r, 1<<20)); err != nil {
				return nil, err
			}
			r.Close()
		default:
			return nil, fmt.Errorf("unsupported cabinet compression %d", typ&0x000f)
		}
	}
	return out.Bytes(), nil
}
