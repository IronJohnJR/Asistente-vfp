define class Hija as Madre of Media.prg

	#if .f.
		local this as Hija of Hija.prg
	#endif

	*-----------------------------------------------------------------------------------------
	function Cerrar() as Void
		dodefault()
	endfunc

	&& AQUI
enddefine
