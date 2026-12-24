define class Madre as Abuela of Base.prg

	#if .f.
		local this as Madre of Media.prg
	#endif

	*-----------------------------------------------------------------------------------------
	function Validar() as Boolean
		return dodefault()
	endfunc

	*-----------------------------------------------------------------------------------------
	function Guardar( toItem as Abuela of Base.prg, tlForzar as Boolean ) as Integer
		return 0
	endfunc

	*-----------------------------------------------------------------------------------------
	function Cerrar() as Void
		&& La sobrescribe Hija: no se ofrece.
	endfunc
enddefine
